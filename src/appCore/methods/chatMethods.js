import { cloudSpace } from '../../cloud/space.js';
import { cloudStorage } from '../../cloud/cache.js';
import { pluginSystem } from '@/core/pluginSystem';
import { MAX_TITLE_LENGTH } from '@/config/constants.js';
import { createUuid, cloneMessagesWithNewIds, normalizeAndRepairChats, sortChatsByCreatedTime } from '@/utils/chatData';
import { createPasswordProof, verifyPasswordProof } from '@/utils/secureArchive.js';
import { generateUniqueBranchTitle } from '@/utils/archive.js';
import { findLatestSnapshot, cloneData } from '@/utils/gamePackRuntime.js';
import {
	loadChatStorageData, saveChatStorageData, saveCurrentChatIdStorageData, clearChatStorageData,
	archiveChatStorageData, archiveChatsStorageData, restoreChatFromArchiveStorageData,
	deleteArchivedChatStorageData, loadArchiveIndex as loadArchiveIndexFromStorage,
	replaceAllStorageData, readHistoryRaw, withChatLock
} from '@/utils/chatStorage';
import {
	mergeHistoryKeepingCurrent, getMultiTabChannel, updateTabHeartbeat
} from '@/utils/multiTabSync';

export const chatMethods = {
	enqueueChatStorageTask(taskFactory) {
		if (!this._chatStorageQueue) {
			this._chatStorageQueue = Promise.resolve();
		}
		const nextTask = this._chatStorageQueue.then(() => taskFactory());
		this._chatStorageQueue = nextTask.catch(() => {});
		return nextTask;
	},
	persistCurrentChatId(chatId) {
		const normalizedChatId = chatId ? String(chatId) : null;
		this.enqueueChatStorageTask(() => saveCurrentChatIdStorageData(normalizedChatId))
			.catch((error) => {
				console.warn('[AppCore] 当前对话ID写入失败', {
					chatId: normalizedChatId,
					error: error?.message || String(error)
				});
			});
		// 同步刷新本页签对当前对话的所有权心跳（切换/新建/删除当前对话都会经过这里）
		this.refreshTabHeartbeat(normalizedChatId);
	},
	refreshTabHeartbeat(chatId = this.currentChatId) {
		if (!this.tabId) return;
		updateTabHeartbeat(this.tabId, chatId);
	},
	broadcastChatSaved() {
		const channel = getMultiTabChannel();
		if (!channel) return;
		try {
			channel.postMessage({ type: 'saved', tabId: this.tabId });
		} catch (error) {
			console.warn('[AppCore] 多页签广播失败', error?.message || String(error));
		}
	},
	/** 已删除对话 id 集合：防止锁内合并从旧 blob 把删掉的对话复活（deleteChat 后 blob 仍含它） */
	getDeletedChatIds() {
		if (!this._deletedChatIds) this._deletedChatIds = new Set();
		return this._deletedChatIds;
	},
	/** 远端 blob 已不再含某删除 id → 该 id 无需再排除，从集合中移除 */
	pruneDeletedChatIds(remote) {
		if (!this._deletedChatIds) return;
		for (const id of [...this._deletedChatIds]) {
			if (!remote.some(c => c && String(c.id) === id)) {
				this._deletedChatIds.delete(id);
			}
		}
	},
	/** 被动页签：重读 blob 合并到内存（保留自己的当前对话），不写回 */
	async reconcileChatHistoryFromStorage() {
		const raw = await readHistoryRaw();
		if (!raw) return;
		let remote = null;
		try { remote = JSON.parse(raw); } catch (error) { return; }
		if (!Array.isArray(remote)) return;
		this.pruneDeletedChatIds(remote);
		const merged = mergeHistoryKeepingCurrent(this.chatHistory, remote, this.currentChatId, this._deletedChatIds);
		if (JSON.stringify(merged) !== JSON.stringify(this.chatHistory)) {
			this.chatHistory = merged;
		}
	},
	scheduleReconcileFromStorage() {
		if (this._reconcileTimer) return;
		this._reconcileTimer = setTimeout(() => {
			this._reconcileTimer = null;
			this.reconcileChatHistoryFromStorage();
		}, 300);
	},
	async tryPersistChatHistory(historyToSave) {
        if(cloudSpace){
            const deleted=[...this.getDeletedChatIds()];const current=this.currentChatId;const stable=JSON.parse(JSON.stringify(historyToSave));
            await this.enqueueChatStorageTask(()=>cloudStorage.saveHot(stable,current,deleted));
            for(const id of deleted)this.getDeletedChatIds().delete(id);
            return;
        }
		const currentChatIdToSave = this.currentChatId ? String(this.currentChatId) : null;
		await this.enqueueChatStorageTask(() =>
			withChatLock(async () => {
				// 锁内"读→合并→写"：先并入其它页签最新提交，再整包写入，避免互相覆盖
				let merged = historyToSave;
				const remoteRaw = await readHistoryRaw();
				if (remoteRaw) {
					try {
						const remote = JSON.parse(remoteRaw);
						if (Array.isArray(remote)) {
							this.pruneDeletedChatIds(remote);
							merged = mergeHistoryKeepingCurrent(historyToSave, remote, currentChatIdToSave, this._deletedChatIds);
						}
					} catch (error) {
						console.warn('[AppCore] 多页签合并失败，按本地快照写入', error?.message || String(error));
					}
				}
				await saveChatStorageData(JSON.stringify(merged), currentChatIdToSave);
			})
		);
		// 放锁后通知其它页签重读合并
		this.broadcastChatSaved();
		return JSON.stringify(historyToSave).length;
	},
	notifyChatSaveFailure(error) {
		const errorText = error?.message || String(error) || '未知错误';
		const signature = `${error?.name || 'Error'}|${errorText}`;
		if (this._chatSaveFailureSignature === signature) {
			return;
		}
		this._chatSaveFailureSignature = signature;
		console.error('[AppCore] 对话保存失败', {
			error: errorText,
			chatId: this.currentChatId,
			chatCount: Array.isArray(this.chatHistory) ? this.chatHistory.length : 0
		});
		this.$message({
			message: `存档保存失败：${errorText}。请立即通过右上角设置按钮下方的"导出存档"功能备份数据，避免数据丢失。`,
			type: 'error',
			duration: 8000,
			showClose: true
		});
	},
	notifyChatSaveRecovered() {
		if (!this._chatSaveFailureSignature) {
			return;
		}
		console.log('[AppCore] 对话保存恢复正常');
		this._chatSaveFailureSignature = null;
		this.$message({
			message: '存档保存已恢复',
			type: 'success',
			duration: 2000
		});
	},
	createMessage(role, content, extra = {}) {
		const now = Date.now();
		return {
			id: createUuid(),
			role,
			content,
			createdAt: new Date(now).toISOString(),
			createdAtMs: now,
			...extra
		};
	},
	createChatRecord({ title = '新对话', messages = [], mode = this.activeMode } = {}) {
		const now = Date.now();
		return {
			id: createUuid(),
			title,
			isTitleManuallyEdited: false,
			messages,
			createdAt: new Date(now).toISOString(),
			createdAtMs: now,
			mode
		};
	},
	syncCurrentChatIdAfterRepair(savedCurrentChatId, idMap) {
		if (!this.chatHistory.length) {
			this.currentChatId = null;
			return;
		}
		const mappedCurrentId = savedCurrentChatId ? (idMap[String(savedCurrentChatId)] || String(savedCurrentChatId)) : null;
		const found = mappedCurrentId ? this.chatHistory.find(chat => chat.id === mappedCurrentId) : null;
		this.currentChatId = found ? found.id : this.chatHistory[0].id;
		this.persistCurrentChatId(this.currentChatId);
	},
	async loadChatHistory() {
		const storageData = await loadChatStorageData();
		const savedHistory = storageData.savedHistory;
		if (savedHistory) {
			try {
				const parsedHistory = JSON.parse(savedHistory);
				const savedCurrentChatId = storageData.savedCurrentChatId;
				const repaired = cloudSpace ? {chats:sortChatsByCreatedTime(parsedHistory),idMap:{},changed:false} : normalizeAndRepairChats(parsedHistory);
				this.chatHistory = repaired.chats;
				this.syncCurrentChatIdAfterRepair(savedCurrentChatId, repaired.idMap);
				console.log('[AppCore] 聊天历史加载完成', {
					source: storageData.source,
					chatCount: this.chatHistory.length
				});
				if (repaired.changed) {
					console.log('[AppCore] 对话数据自动修复完成', repaired.stats);
					this.saveChatHistory();
				}
				if (this.chatHistory.length > 0) {
					const currentChat = this.chatHistory.find(chat => chat.id === this.currentChatId);
					if (currentChat?.mode) {
						const resolvedMode = this.resolveAvailableMode(currentChat.mode);
						const modeChanged = currentChat.mode !== resolvedMode;
						this.activeMode = resolvedMode;
						if (modeChanged) {
							console.log('[AppCore] Chat mode unavailable, fallback to standard-chat:', currentChat.mode);
						}
						currentChat.mode = resolvedMode;
						pluginSystem.setActive(resolvedMode);
						if (modeChanged) {
							this.saveChatHistory();
						}
					} else {
						this.activeMode = 'standard-chat';
						pluginSystem.setActive('standard-chat');
					}
				}
			} catch (error) {
				console.error('[AppCore] 读取对话历史失败，已重置并创建新对话', error);
				await this.enqueueChatStorageTask(() => clearChatStorageData());
				this.chatHistory = [];
				this.currentChatId = null;
			}
		}
		if (!this.currentChatId && !cloudSpace) {
			this.createNewChat();
		}
		// 加载归档索引（轻量数据，启动时一并加载）
		try {
			this.archiveIndex = await loadArchiveIndexFromStorage();
			console.log('[AppCore] 归档索引加载完成', { archiveCount: this.archiveIndex.length });
		} catch (err) {
			console.warn('[AppCore] 归档索引加载失败，使用空索引', err);
			this.archiveIndex = [];
		}
	},
	createNewChat() {
		const newChat = this.createChatRecord({
			title: '新对话',
			messages: [],
			mode: this.activeMode
		});
		this.chatHistory.push(newChat);
		this.chatHistory = sortChatsByCreatedTime(this.chatHistory);
		this.currentChatId = newChat.id;
		this.persistCurrentChatId(newChat.id);
		this.saveChatHistory();
		this.stopCacheCountdown();
		if (!this.isDesktop) this.showSidebar = false;
	},
	switchChat(chatId) {
		this.currentChatId = chatId;
		this.unlockPasswordInput = '';
		this.stopCacheCountdown();
		this.persistCurrentChatId(chatId);
		const chat = this.chatHistory.find(c => c.id === chatId);
		if (chat?.mode) {
			const resolvedMode = this.resolveAvailableMode(chat.mode);
			const modeChanged = chat.mode !== resolvedMode;
			this.activeMode = resolvedMode;
			if (modeChanged) {
				console.log('[AppCore] Switch chat mode unavailable, fallback to standard-chat:', chat.mode);
			}
			chat.mode = resolvedMode;
			pluginSystem.setActive(resolvedMode);
			if (modeChanged) {
				this.saveChatHistory();
			}
		} else {
			this.activeMode = 'standard-chat';
			pluginSystem.setActive('standard-chat');
		}
		if (!this.isDesktop) this.showSidebar = false;
	},
	deleteChat(chatId) {
		const index = this.chatHistory.findIndex(chat => chat.id === chatId);
		if (index !== -1) {
			const wasCurrent = this.currentChatId === chatId;
			this.chatHistory.splice(index, 1);
			// 记录已删除 id：锁内合并时旧 blob 仍含该对话，若不排除会被复活
			this.getDeletedChatIds().add(String(chatId));
			if (this.verifiedProtectedChatId === chatId) {
				this.verifiedProtectedChatId = null;
			}
			this.chatHistory = sortChatsByCreatedTime(this.chatHistory);
			if (this.chatHistory.length === 0) {
                if(cloudSpace){this.currentChatId=null;this.persistCurrentChatId(null)}else this.createNewChat();
			} else if (wasCurrent) {
				this.currentChatId = this.chatHistory[0].id;
				this.persistCurrentChatId(this.currentChatId);
			}
			if (wasCurrent) {
				this.stopCacheCountdown();
			}
			this.saveChatHistory();
		}
	},
	/** 清空热区与归档区全部对话，保留 API 等配置；清空后新建一条空对话 */
	async clearAllChats() {
        if(cloudSpace)return;
		const hotCount = Array.isArray(this.chatHistory) ? this.chatHistory.length : 0;
		const archiveCount = Array.isArray(this.archiveIndex) ? this.archiveIndex.length : 0;
		const total = hotCount + archiveCount;
		if (total <= 0) {
			this.$message({ message: '当前没有可清空的对话', type: 'info', duration: 2000 });
			return;
		}

		console.log('[AppCore] 开始清空全部对话', { hotCount, archiveCount });
		try {
			await this.enqueueChatStorageTask(() => replaceAllStorageData({
				hotHistory: [],
				archivedChats: [],
				archiveIndex: [],
				currentChatId: null
			}));

			this.verifiedProtectedChatId = null;
			this.unlockPasswordInput = '';
			this.archiveIndex = [];
			this.chatHistory = [];
			this.currentChatId = null;
			this.stopCacheCountdown();
			this.createNewChat();

			this.$message({
				message: `已清空全部对话（热区 ${hotCount} 条 + 归档 ${archiveCount} 条）`,
				type: 'success',
				duration: 2500
			});
			console.log('[AppCore] 清空全部对话完成', { hotCount, archiveCount });
		} catch (err) {
			console.error('[AppCore] 清空全部对话失败', err);
			this.$message({
				message: '清空失败：' + (err.message || '未知错误'),
				type: 'error',
				duration: 3000
			});
		}
	},
	isChatProtected(chat) {
		return Boolean(chat?.protection?.enabled);
	},
	async unlockCurrentChat() {
		try {
			const chat = this.currentChat;
			if (!chat || !this.isChatProtected(chat)) {
				console.warn('[AppCore] 无法解锁对话：当前对话未启用密码');
				this.$message({ message: '当前对话未设置屏幕锁', type: 'warning', duration: 2000 });
				return;
			}
			const input = typeof this.unlockPasswordInput === 'string' ? this.unlockPasswordInput.trim() : '';
			if (!input) {
				this.$message({ message: '请输入屏幕锁密码', type: 'warning', duration: 2000 });
				return;
			}
			const passed = await verifyPasswordProof(input, chat.protection);
			if (!passed) {
				console.warn('[AppCore] 对话解锁失败，校验不通过', { chatId: chat.id });
				this.$message({ message: '屏幕锁密码错误', type: 'error', duration: 2000 });
				return;
			}
			this.verifiedProtectedChatId = chat.id;
			this.unlockPasswordInput = '';
			console.log('[AppCore] 对话解锁成功', { chatId: chat.id });
			this.$message({ message: '对话已解锁', type: 'success', duration: 2000 });
		} catch (error) {
			console.error('[AppCore] 解锁对话时出错', error);
			this.$message({ message: '解锁失败：' + (error.message || '未知错误'), type: 'error', duration: 3000 });
		}
	},
	async removeChatProtection(chatId) {
		try {
			const chat = this.chatHistory.find(c => c.id === chatId);
			if (!chat) {
				console.warn('[AppCore] 无法取消对话密码：找不到对话', { chatId });
				this.$message({ message: '找不到指定的对话', type: 'error', duration: 2000 });
				return;
			}
			if (!this.isChatProtected(chat)) {
				this.$message({ message: '当前对话未设置屏幕锁', type: 'warning', duration: 2000 });
				return;
			}
			const removePassword = await this.promptPassword('取消屏幕锁', `请输入"${chat.title || '新对话'}"的当前屏幕锁密码`);
			if (removePassword === null) {
				return;
			}
			const passed = await verifyPasswordProof(removePassword, chat.protection);
			if (!passed) {
				console.warn('[AppCore] 移除对话密码失败，校验不通过', { chatId: chat.id });
				this.$message({ message: '屏幕锁密码错误，无法取消', type: 'error', duration: 2000 });
				return;
			}
			delete chat.protection;
			if (this.verifiedProtectedChatId === chat.id) {
				this.verifiedProtectedChatId = null;
			}
			this.unlockPasswordInput = '';
			this.saveChatHistory();
			console.log('[AppCore] 已移除对话密码', { chatId: chat.id });
			this.$message({ message: '已取消屏幕锁', type: 'success', duration: 2000 });
		} catch (error) {
			console.error('[AppCore] 移除对话密码时出错', error);
			this.$message({ message: '操作失败：' + (error.message || '未知错误'), type: 'error', duration: 3000 });
		}
	},
	async configureChatProtection(chatId) {
		try {
			const chat = this.chatHistory.find(c => c.id === chatId);
			if (!chat) {
				console.warn('[AppCore] 无法设置对话密码：找不到对话', { chatId });
				this.$message({ message: '找不到指定的对话', type: 'error', duration: 2000 });
				return;
			}
			if (!this.isChatProtected(chat)) {
				const password = await this.promptPassword('设置屏幕锁', `为"${chat.title || '新对话'}"设置屏幕锁密码`);
				if (password === null) {
					return;
				}
				chat.protection = {
					enabled: true,
					...(await createPasswordProof(password))
				};
				if (this.currentChatId === chat.id) {
					this.verifiedProtectedChatId = chat.id;
				}
				this.saveChatHistory();
				console.log('[AppCore] 已设置对话密码', { chatId: chat.id });
				this.$message({ message: '已设置屏幕锁', type: 'success', duration: 2000 });
				this.showPasswordTip(password, '屏幕锁密码');
				return;
			}
			this.$message({ message: '当前对话已设置屏幕锁，请使用“取消屏幕锁”', type: 'warning', duration: 2500 });
		} catch (error) {
			console.error('[AppCore] 设置对话密码时出错', error);
			this.$message({ message: '操作失败：' + (error.message || '未知错误'), type: 'error', duration: 3000 });
		}
	},
	async saveChatHistory() {
		try {
			await this.tryPersistChatHistory(this.chatHistory);
			this.notifyChatSaveRecovered();
		} catch (error) {
			this.notifyChatSaveFailure(error);
		}
	},
	/**
	 * 节流版保存，供 update-chat 事件使用。
	 * 同一节流周期内多次调用只会触发一次实际写入。
	 */
	scheduleChatSave() {
		if (this._chatSaveTimer) return;
		this._chatSaveTimer = setTimeout(() => {
			this._chatSaveTimer = null;
			this.saveChatHistory();
		}, 800);
	},
	/**
	 * 立即执行挂起的节流保存（用于 pagehide / visibilitychange）。
	 */
	flushPendingSave() {
		if (!this._chatSaveTimer) return;
		clearTimeout(this._chatSaveTimer);
		this._chatSaveTimer = null;
		this.saveChatHistory();
	},
	changeChatTitle({ id, title }) {
		const chat = this.chatHistory.find(c => c.id === id);
		if (chat) {
			const hasTitleChanged = chat.title !== title;
			chat.title = title;
			if (hasTitleChanged) {
				chat.isTitleManuallyEdited = true;
				console.log('[AppCore] 对话标题已手动修改', { chatId: id, title });
			}
			this.saveChatHistory();
		}
	},
	async requestEditCurrentChatTitle() {
		if (!this.currentChat) {
			console.warn('[AppCore] 无法修改标题：当前没有选中对话');
			return;
		}
		const currentTitle = this.currentChat.title || '新对话';
		console.log('[AppCore] 触发快捷修改当前对话标题', { chatId: this.currentChat.id });
		try {
			const { value } = await this.$prompt('请输入新的对话标题', '修改对话标题', {
				confirmButtonText: '确定',
				cancelButtonText: '取消',
				inputValue: currentTitle,
				inputPlaceholder: '请输入标题',
				closeOnClickModal: false
			});
			const trimmedTitle = String(value || '').trim();
			if (!trimmedTitle) {
				this.$message({ message: '标题不能为空', type: 'warning', duration: 2000 });
				return;
			}
			const finalTitle = trimmedTitle.length > MAX_TITLE_LENGTH
				? trimmedTitle.slice(0, MAX_TITLE_LENGTH)
				: trimmedTitle;
			if (finalTitle === currentTitle) {
				return;
			}
			this.changeChatTitle({ id: this.currentChat.id, title: finalTitle });
		} catch (error) {
			if (error === 'cancel' || error === 'close') {
				console.log('[AppCore] 用户取消快捷修改对话标题', { chatId: this.currentChat.id });
				return;
			}
			console.error('[AppCore] 快捷修改对话标题失败', error);
			this.$message({ message: '修改标题失败', type: 'error', duration: 2000 });
		}
	},
	forkChatAt(index) {
		if (!this.currentChat) return;
		const messagesToKeep = this.currentChat.messages.slice(0, index + 1);
		const newMessages = cloneMessagesWithNewIds(messagesToKeep);
		const newChat = this.createChatRecord({
			title: this.generateBranchTitle(this.currentChat.title),
			messages: newMessages,
			mode: this.currentChat.mode || this.activeMode
		});
		if (this.isChatProtected(this.currentChat)) {
			newChat.protection = { ...this.currentChat.protection };
			console.log('[AppCore] 分支对话继承密码保护', { sourceChatId: this.currentChat.id, branchChatId: newChat.id });
		}
		if (this.currentChat.isTitleManuallyEdited) {
			newChat.isTitleManuallyEdited = true;
			console.log('[AppCore] 分支对话继承标题手动编辑状态', { sourceChatId: this.currentChat.id, branchChatId: newChat.id });
		}
		// GameMode：从目标消息的快照恢复游戏状态
		const sourceGameMode = this.currentChat.metadata?.gameMode;
		if (sourceGameMode) {
			if (!newChat.metadata) newChat.metadata = {};
			newChat.metadata.gameMode = cloneData(sourceGameMode);
			// 从分支点消息的快照恢复精确状态
			const found = findLatestSnapshot(messagesToKeep, index);
			if (found?.snapshot) {
				newChat.metadata.gameMode.state = cloneData(found.snapshot.state);
				if (found.snapshot.triggerState) {
					newChat.metadata.gameMode.triggerState = cloneData(found.snapshot.triggerState);
				}
				console.log('[AppCore] 分支对话从消息快照恢复游戏状态', {
					sourceChatId: this.currentChat.id,
					branchChatId: newChat.id,
					snapshotIndex: found.index
				});
			} else {
				console.log('[AppCore] 分支对话继承当前游戏状态（无历史快照）', {
					sourceChatId: this.currentChat.id,
					branchChatId: newChat.id
				});
			}
		}
		this.chatHistory.push(newChat);
		this.chatHistory = sortChatsByCreatedTime(this.chatHistory);
		this.currentChatId = newChat.id;
		this.persistCurrentChatId(newChat.id);
		this.saveChatHistory();
		this.$message({ message: '已从此处分叉对话', type: 'success', duration: 2000 });
	},
	generateBranchTitle(originalTitle) {
		return generateUniqueBranchTitle(originalTitle, true);
	},
	enableEditMessage(index) {
		this.editingMessage = {
			index: index,
			content: this.currentChat.messages[index].content
		};
		this.showEditDialog = true;
	},
	saveEditedMessageDialog(editedContent) {
		if (editedContent) {
			this.currentChat.messages[this.editingMessage.index].content = editedContent;
			this.saveChatHistory();
			this.$message({ message: '消息已更新', type: 'success', duration: 2000 });
			this.showEditDialog = false;
			this.editingMessage = { index: null, content: '' };
		}
	},
	confirmRegenerateMessage() {
		if (!this.currentChat || this.currentChat.messages.length === 0) return;
		const lastMessage = this.currentChat.messages[this.currentChat.messages.length - 1];
		if (lastMessage.role === 'assistant') {
			this.currentChat.messages.pop();
			this.saveChatHistory();
		}
		if (this.$refs.currentMode && this.$refs.currentMode.handleSend) {
			for (let i = this.currentChat.messages.length - 1; i >= 0; i--) {
				if (this.currentChat.messages[i].role === 'user') {
					this.$refs.currentMode.inputMessage = this.currentChat.messages[i].content;
					this.currentChat.messages.splice(i, 1);
					this.$refs.currentMode.handleSend();
					break;
				}
			}
		}
	},
	confirmDeleteMessage(index) {
		this.$confirm('确定删除这条消息吗？', '确认删除', {
			confirmButtonText: '删除',
			cancelButtonText: '取消',
			type: 'warning',
			closeOnClickModal: false
		}).then(() => {
			this.currentChat.messages.splice(index, 1);
			this.saveChatHistory();
			this.$message({ message: '消息已删除', type: 'success', duration: 2000 });
		}).catch(() => {});
	},
	toggleReasoning(index) {
		this.currentChat.messages[index].isReasoningCollapsed = !this.currentChat.messages[index].isReasoningCollapsed;
		this.saveChatHistory();
	},
	toggleMessageCollapse(index) {
		if (this.currentChat && this.currentChat.messages[index]) {
			this.currentChat.messages[index].isCollapsed = !this.currentChat.messages[index].isCollapsed;
			this.saveChatHistory();
		}
	},
	/**
	 * 设置/取消消息的手动提示词缓存点
	 * @param {number} index - 消息索引
	 * @param {string|null} value - '5m' | '1h' | null（取消）
	 *
	 * 存为消息可选字段 cacheBreakpoint，老对话无此字段 = 无手动点，零迁移。
	 * 手动点自带 TTL，与全局开关协同（全局填充剩余名额）。
	 */
	setCacheBreakpoint(index, value) {
		if (!this.currentChat || !this.currentChat.messages[index]) return;
		const msgs = this.currentChat.messages;
		const msg = msgs[index];
		if (value === '5m' || value === '1h') {
			// 约束：一个对话最多一个手动缓存点。标新的前，清除其它手动点，
			// 保证 UI 徽章（紫色 5m/1h）与实际生效（applyPromptCacheControl 取最后一条手动点）一致。
			msgs.forEach((m, i) => {
				if (i !== index && m?.cacheBreakpoint) {
					delete m.cacheBreakpoint;
				}
			});
			msg.cacheBreakpoint = value;
			this.$message({ message: `已设为手动缓存点（${value === '5m' ? '5 分钟' : '1 小时'}）`, type: 'success', duration: 1500 });
		} else {
			// value === null：删除手动标记。
			// 该位置若本就是自动点 → 自动策略重新接管（恢复自动）；
			// 否则 → 彻底不缓存（取消）。两者都正确，UI 菜单已据 wouldBeAuto 区分文案。
			delete msg.cacheBreakpoint;
			this.$message({ message: '已清除手动缓存点', type: 'info', duration: 1500 });
		}
		this.saveChatHistory();
	},

	// ── 冷热分离：归档相关方法 ──

	buildArchiveIndexItem(chat) {
		return {
			id: chat.id,
			title: chat.title || '新对话',
			createdAtMs: chat.createdAtMs || Date.now()
		};
	},

	buildNextArchiveIndex(archivedChats = [], currentIndex = this.archiveIndex) {
		const archivedIds = new Set(
			(Array.isArray(archivedChats) ? archivedChats : [])
				.map(chat => chat?.id)
				.filter(Boolean)
		);
		const baseIndex = (Array.isArray(currentIndex) ? currentIndex : [])
			.filter(item => item?.id && !archivedIds.has(item.id));
		const appendedItems = (Array.isArray(archivedChats) ? archivedChats : [])
			.filter(chat => chat?.id)
			.map(chat => this.buildArchiveIndexItem(chat));
		return sortChatsByCreatedTime([...baseIndex, ...appendedItems]);
	},

	/** 归档单条对话（热→冷） */
	async archiveChat(chatId) {
		const index = this.chatHistory.findIndex(c => c.id === chatId);
		if (index === -1) return;

		const chat = this.chatHistory[index];
		const nextHotHistory = sortChatsByCreatedTime(this.chatHistory.filter(item => item.id !== chatId));
		const nextArchiveIndex = this.buildNextArchiveIndex([chat]);
		const nextCurrentChatId = this.currentChatId === chatId
			? (nextHotHistory[0]?.id || null)
			: this.currentChatId;

		try {
			await this.enqueueChatStorageTask(() => archiveChatStorageData(chat, nextHotHistory, nextCurrentChatId, nextArchiveIndex));

			this.archiveIndex = nextArchiveIndex;
			this.chatHistory = nextHotHistory;
			if (this.verifiedProtectedChatId === chatId) {
				this.verifiedProtectedChatId = null;
			}

			if (this.currentChatId === chatId) {
				if (nextCurrentChatId) {
					this.switchChat(nextCurrentChatId);
				} else {
					this.currentChatId = null;
					this.createNewChat();
				}
			}

			this.$message({ message: '对话已归档，可在侧边栏底部取回', type: 'success', duration: 2500 });
			console.log('[AppCore] 对话已归档', { chatId, title: chat.title });
		} catch (err) {
			console.error('[AppCore] 归档对话失败', err);
			this.$message({ message: '归档失败：' + (err.message || '未知错误'), type: 'error', duration: 3000 });
		}
	},

	/** 取回归档对话（冷→热） */
	async restoreChat(chatId) {
		const hotHistoryWithoutChat = this.chatHistory.filter(item => item.id !== chatId);
		const nextArchiveIndex = (Array.isArray(this.archiveIndex) ? this.archiveIndex : [])
			.filter(item => item.id !== chatId);

		try {
			const chat = await this.enqueueChatStorageTask(() => restoreChatFromArchiveStorageData(chatId, hotHistoryWithoutChat, chatId, nextArchiveIndex));
			if (!chat) {
				this.$message({ message: '未找到该归档对话', type: 'warning', duration: 2000 });
				return;
			}

			this.archiveIndex = nextArchiveIndex;
			this.chatHistory = sortChatsByCreatedTime([...hotHistoryWithoutChat, chat]);
			if (this.verifiedProtectedChatId === chatId) {
				this.verifiedProtectedChatId = null;
			}

			this.switchChat(chat.id);
			this.$message({ message: '对话已取回', type: 'success', duration: 2000 });
			console.log('[AppCore] 对话已取回', { chatId, title: chat.title });
		} catch (err) {
			console.error('[AppCore] 取回归档对话失败', err);
			this.$message({ message: '取回失败：' + (err.message || '未知错误'), type: 'error', duration: 3000 });
		}
	},

	/** 删除归档对话（永久删除冷区对话） */
	async deleteArchivedChat(chatId) {
		const nextArchiveIndex = (Array.isArray(this.archiveIndex) ? this.archiveIndex : [])
			.filter(item => item.id !== chatId);

		try {
			await this.enqueueChatStorageTask(() => deleteArchivedChatStorageData(chatId, nextArchiveIndex));
			this.archiveIndex = nextArchiveIndex;
			this.$message({ message: '归档对话已删除', type: 'success', duration: 2000 });
			console.log('[AppCore] 归档对话已删除', { chatId });
		} catch (err) {
			console.error('[AppCore] 删除归档对话失败', err);
			this.$message({ message: '删除失败：' + (err.message || '未知错误'), type: 'error', duration: 3000 });
		}
	},

	/** 批量归档旧对话（保留最近 threshold 条） */
	async archiveOldChats(threshold = 50) {
		if (this.chatHistory.length <= threshold) {
			this.$message({ message: `当前对话数量不超过 ${threshold} 条，无需归档`, type: 'info', duration: 2000 });
			return;
		}

		const sorted = sortChatsByCreatedTime(this.chatHistory);
		const hot = sorted.slice(0, threshold);
		const cold = sorted.slice(threshold);

		// 确保当前对话不被归档
		const currentInCold = cold.findIndex(c => c.id === this.currentChatId);
		if (currentInCold !== -1) {
			const [currentChat] = cold.splice(currentInCold, 1);
			hot.push(currentChat);
		}

		if (cold.length === 0) {
			this.$message({ message: '没有可归档的对话', type: 'info', duration: 2000 });
			return;
		}

		const nextHotHistory = sortChatsByCreatedTime(hot);
		const nextArchiveIndex = this.buildNextArchiveIndex(cold);
		const nextCurrentChatId = nextHotHistory.find(chat => chat.id === this.currentChatId)
			? this.currentChatId
			: (nextHotHistory[0]?.id || null);

		try {
			await this.enqueueChatStorageTask(() => archiveChatsStorageData(cold, nextHotHistory, nextCurrentChatId, nextArchiveIndex));

			this.archiveIndex = nextArchiveIndex;
			this.chatHistory = nextHotHistory;

			if (nextCurrentChatId && nextCurrentChatId !== this.currentChatId) {
				this.switchChat(nextCurrentChatId);
			} else if (!nextCurrentChatId) {
				this.currentChatId = null;
				this.createNewChat();
			}

			this.$message({ message: `已归档 ${cold.length} 条旧对话`, type: 'success', duration: 2500 });
			console.log('[AppCore] 批量归档完成', { archivedCount: cold.length, hotCount: nextHotHistory.length });
		} catch (err) {
			console.error('[AppCore] 批量归档失败', err);
			this.$message({ message: '批量归档失败：' + (err.message || '未知错误'), type: 'error', duration: 3000 });
		}
	}
};

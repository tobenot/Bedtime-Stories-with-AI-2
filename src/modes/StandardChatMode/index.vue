<!--
	标准对话模式插件
	提供基础的AI对话功能
-->
<template>
	<div class="standard-chat-mode">
		<el-main 
			ref="container" 
			class="message-list"
			@scroll="handleScroll"
		>
			<!-- Debug info (only in development) -->
			<div v-if="isDevelopment" class="debug-info bg-yellow-100 p-2 mb-4 rounded text-xs">
				<strong>Debug Info:</strong> 
				Messages: {{ messages.length }}, 
				API Key: {{ !!apiKey }}, 
				Backend Proxy: {{ isBackendProxy }}, 
				Typing: {{ isTyping }}
			</div>
			<!-- API Key提示 -->
			<template v-if="!hasValidAuth && !messages.length">
				<el-alert type="info" :closable="false" show-icon>
					<template #title>
						<div class="text-lg font-semibold text-primary">
							{{ isBackendProxy ? '当前是后端代理模式，需要配置连接信息' : '请先设置API Key' }}
						</div>
					</template>
					<template #default>
						<div class="text-base text-customGray">
							<template v-if="!isBackendProxy">
								请前往 <a href="https://cloud.siliconflow.cn/i/M9KJQRfy" target="_blank" class="text-secondary underline">硅基流动(本项目邀请码)</a><br> 
								注册账号，获取您的 API Key<br>新注册用户有14元免费额度。
							</template>
							<template v-else>
								当前使用后端代理模式，请配置代理地址和功能密码。
								<br>如需使用API Key模式，请在设置中切换到其他预设。
							</template>
							<br>
							点击右上角
							<el-button type="link" class="inline-block text-blue-500 p-0" @click="$emit('open-settings')">
								<el-icon><Setting /></el-icon> 设置
							</el-button>
							按钮配置
						</div>
					</template>
				</el-alert>
			</template>

			<!-- 空状态 -->
			<EmptyState
				v-else-if="!messages.length"
				title="开始新的对话吧！"
				:description="emptyDescription"
			>
				<template #icon>
					<img src="/logo.svg" alt="Logo" class="w-12 h-12 inline-block" />
				</template>
				<template #default>
					<div class="software-info mb-4">
						<h1 class="software-title text-3xl font-bold text-primary">与AI的睡前故事 2</h1>
						<p class="software-author text-lg text-gray-700">作者：tobenot</p>
						<p class="software-message text-sm text-gray-600">
							以 AI 对话为核心：聊天记录默认保存在浏览器本地，可随时导出、归档、导入或清理；在支持的模型上，还可以自己控制 Prompt Cache。
						</p>
						<p class="software-message text-sm text-gray-600">
							因为喜欢和AI玩文字游戏和聊各种东西，所以做了这个项目，希望你也喜欢！
						</p>
					</div>
				</template>
				<template #actions>
					<el-button class="btn-small" @click="$emit('focus-input')">手动输入</el-button>
					<el-button class="btn-small ml-2" @click="$emit('open-script-panel')">选择剧本</el-button>
				</template>
			</EmptyState>

		<!-- 消息列表 -->
		<template v-else>
			<div
				v-for="(msg, index) in messages"
				:key="msg.id || index"
				class="mb-6 flex flex-col"
				:class="msg.role === 'user' ? 'items-end' : 'items-start'"
			>
				<MessageBubble
					:role="msg.role"
					:data-message-index="index"
					:content="msg.content"
					:reasoning-content="msg.reasoning_content"
					:is-reasoning-collapsed="msg.isReasoningCollapsed"
					:is-collapsed="msg.isCollapsed"
				>
					<template #controls>
						<!-- 注意：不要用插槽回传的 message（MessageBubble 会构造一个不含
							 cacheBreakpoint 等字段的副本），直接绑 v-for 的真实消息对象 msg，
							 否则缓存徽章/状态永远反映不到手动标记 -->
						<MessageControls
							:message="msg"
							:messages="messages"
							:index="index"
							:is-last="index === messages.length - 1"
							:is-typing="isTyping"
							:cache-available="config.promptCacheAvailable !== false"
							:cache-unavailable-reason="config.promptCacheUnavailableReason"
							:prompt-cache-ttl="config.promptCacheTtl"
							@copy="$emit('copy-message', msg.content)"
							@edit="$emit('edit-message', index)"
							@regenerate="$emit('regenerate-message')"
							@delete="$emit('delete-message', index)"
							@toggle-reasoning="$emit('toggle-reasoning', index)"
							@fork="$emit('fork-chat', index)"
							@cache-breakpoint="$emit('set-cache-breakpoint', index, $event)"
							@toggle-collapse="toggleMessageCollapse(index)"
						/>
					</template>
				</MessageBubble>
				<div class="mt-1 text-sm text-gray-400 px-2">
					<div v-if="msg.usage">
						输入 {{ msg.usage.inputTokens }}（缓存 {{ msg.usage.cacheReadTokens }}）
					</div>
					<div>
						约 {{ messageTokenStats[index]?.messageTokens || 0 }} tokens，累计 {{ messageTokenStats[index]?.cumulativeTokens || 0 }} tokens，{{ formatMessageTime(msg) }}
					</div>
				</div>
				<div
					v-if="showTitleReminderForMessage(msg, index)"
					class="title-reminder mt-2 px-3 py-2 text-xs rounded"
				>
					<span>你还没有手动修改当前对话标题。</span>
					<el-button
						type="primary"
						link
						size="small"
						class="ml-2"
						@click="handleRequestEditCurrentChatTitle"
					>
						立即修改标题
					</el-button>
				</div>
			</div>
			
			<!-- 输入中指示器 -->
			<div v-if="isTyping" class="message-bubble assistant-message">
				<div class="typing-indicator">
					<div class="dot" style="animation-delay: 0s"></div>
					<div class="dot" style="animation-delay: 0.2s"></div>
					<div class="dot" style="animation-delay: 0.4s"></div>
				</div>
			</div>
		</template>
		</el-main>

		<!-- 输入区域 -->
		<ChatInput
			v-model="inputMessage"
			:disabled="!hasValidAuth"
			:is-loading="isLoading"
			:error-message="errorMessage"
			:enable-send-without-reply="true"
			@send="handleSend"
			@cancel="handleCancel"
			ref="inputRef"
		/>
	</div>
</template>

<script>
import { Setting } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';
import MessageBubble from '@/shared/components/MessageBubble.vue';
import ChatInput from '@/shared/components/ChatInput.vue';
import EmptyState from '@/shared/components/EmptyState.vue';
import MessageControls from './components/MessageControls.vue';
import { throttle } from '@/utils/throttleHelper';
import { createUuid } from '@/utils/chatData';
import { autoTitleFromFirstUserContent } from '@/utils/archive';
import { callAiModel } from '@/core/services/aiService';

export default {
	name: 'StandardChatMode',
	components: {
		Setting,
		MessageBubble,
		ChatInput,
		EmptyState,
		MessageControls
	},
	props: {
		// 从微内核传入的配置
		config: {
			type: Object,
			default: () => ({})
		},
		// 当前对话数据
		chat: {
			type: Object,
			default: null
		}
	},
	emits: [
		'open-settings',
		'focus-input',
		'open-script-panel',
		'copy-message',
		'edit-message',
		'regenerate-message',
		'delete-message',
		'toggle-reasoning',
		'update-chat',
		'scroll-bottom-changed',
		'scroll-progress',
		'summary-message',
		'fork-chat',
		'set-cache-breakpoint',
		'request-edit-current-chat-title',
		'start-cache-countdown'
	],
	data() {
		return {
			inputMessage: '',
			isLoading: false,
			isTyping: false,
			errorMessage: '',
			abortController: null,
			isAtBottom: true,
			throttledScroll: null,
			throttledHandleScroll: null
		};
	},
	computed: {
		apiKey() {
			return this.config.apiKey || '';
		},
		isBackendProxy() {
			return this.config.isBackendProxy || false;
		},
		hasValidAuth() {
			const local = /^https?:\/\/(127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1\]|::1)([/:]|$)/i.test(this.config.apiUrl || '');
			return this.isBackendProxy || this.config.currentPreset?.apiKeyRequired === false || local || !!this.apiKey;
		},
		emptyDescription() {
			return '如果你要把这里当做普通的对话，请直接像在官方app那样使用~\n如果你要玩剧本，请选择剧本，或者自己在下方输入框输入你想要的故事开头！';
		},
		messages() {
			return this.chat?.messages || [];
		},
		/** 当前生效的缓存 TTL：'5m' | '1h' | null（全局优先，否则取最后一条手动断点） */
		activeCacheTtl() {
			if (this.config.promptCacheAvailable === false) return null;
			const global = this.config.promptCacheTtl;
			if (global === '5m' || global === '1h') return global;
			for (let i = this.messages.length - 1; i >= 0; i--) {
				const bp = this.messages[i]?.cacheBreakpoint;
				if (bp === '5m' || bp === '1h') return bp;
			}
			return null;
		},
		isDevelopment() {
			return import.meta.env.DEV;
		},
		messageTokenStats() {
			const stats = [];
			let cumulativeTokens = 0;
			for (const message of this.messages || []) {
				const messageTokens = this.roughTokenCount(message?.content || '');
				cumulativeTokens += messageTokens;
				stats.push({
					messageTokens,
					cumulativeTokens
				});
			}
			return stats;
		},
		isCurrentChatTitleManuallyEdited() {
			return Boolean(this.chat?.isTitleManuallyEdited);
		}
	},
	watch: {
		messages(newMessages, oldMessages) {
			if (newMessages.length > (oldMessages?.length || 0)) {
				this.$nextTick(() => {
					this.scrollToBottom();
				});
			}
		}
	},
	mounted() {
		console.log('[StandardChatMode] Mounted');
		this.throttledScroll = throttle(() => {
			this.scrollToBottom();
		}, 100);
		this.throttledHandleScroll = throttle(() => {
			this.emitScrollState();
		}, 100);
		this.$nextTick(() => {
			this.emitScrollState();
			this.isAtBottom = true;
		});
	},
	methods: {
		formatMessageTime(message) {
			const raw = message?.createdAtMs ?? message?.createdAt;
			if (raw === undefined || raw === null || raw === '') return '--';
			const date = typeof raw === 'number' ? new Date(raw) : new Date(String(raw));
			if (Number.isNaN(date.getTime())) return '--';
			const year = date.getFullYear();
			const month = String(date.getMonth() + 1).padStart(2, '0');
			const day = String(date.getDate()).padStart(2, '0');
			const hour = String(date.getHours()).padStart(2, '0');
			const minute = String(date.getMinutes()).padStart(2, '0');
			const second = String(date.getSeconds()).padStart(2, '0');
			return `${year}-${month}-${day} ${hour}:${minute}:${second}`;
		},
		roughTokenCount(text) {
			let cn = 0;
			let en = 0;
			let other = 0;
			for (const char of text || '') {
				if (/[\u4e00-\u9fff]/.test(char)) cn += 1;
				else if (/[a-zA-Z]/.test(char)) en += 1;
				else other += 1;
			}
			return Math.round(cn * 1.25 + en * 0.35 + other * 0.6);
		},
		handleScroll() {
			if (this.throttledHandleScroll) {
				this.throttledHandleScroll();
			}
		},
		emitScrollState() {
			let container = this.$refs.container;
			if (container && container.$el) container = container.$el;
			if (!container) return;
			
			const threshold = 50;
			const distanceFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
			this.isAtBottom = distanceFromBottom <= threshold;
			
			this.$emit('scroll-bottom-changed', distanceFromBottom > 150);
			const maxScroll = container.scrollHeight - container.clientHeight;
			const percent = maxScroll > 0 ? (container.scrollTop / maxScroll) * 100 : 0;
			this.$emit('scroll-progress', Math.min(Math.max(percent, 0), 100));
		},
		async handleSend(mode = 'normal') {
			if (!this.inputMessage.trim() || this.isLoading) {
				return;
			}

			const sendMode = mode === 'no-reply' ? 'no-reply' : 'normal';
			console.log('[StandardChatMode] Send message:', { mode: sendMode, text: this.inputMessage });

			const userMessage = {
				id: createUuid(),
				role: 'user',
				content: this.inputMessage.trim(),
				createdAt: new Date().toISOString(),
				createdAtMs: Date.now()
			};

			this.chat.messages.push(userMessage);
			this.$emit('update-chat');
			this.isAtBottom = true;

			if (sendMode === 'no-reply') {
				this.inputMessage = '';
				this.errorMessage = '';
				ElMessage.success('已发送用户消息，未触发回复');
				console.log('[StandardChatMode] Sent user message without AI reply');
				if (this.chat.messages.length === 1 && this.chat.title === '新对话') {
					this.generateChatTitle(userMessage.content);
				}
				return;
			}
			
			const inputText = this.inputMessage;
			this.inputMessage = '';
			this.isLoading = true;
			this.isTyping = true;
			this.errorMessage = '';

			// 缓存倒计时对齐官方「response begins」：首个流式 chunk 到达时才触发，
			// 而非发送瞬间（见 memory: anthropic-prompt-cache-ttl-timing）。
			// 仅 5m 显示；1h 用户自行掌握。
			const cacheTtl = this.activeCacheTtl;
			let cacheCountdownStarted = false;

			const assistantMessage = {
				id: createUuid(),
				role: 'assistant',
				content: '',
				reasoning_content: '',
				isReasoningCollapsed: this.config.defaultHideReasoning || false,
				createdAt: new Date().toISOString(),
				createdAtMs: Date.now(),
				usage: null
			};
			
			this.chat.messages.push(assistantMessage);
			this.isAtBottom = true;

			try {
				// 创建中止控制器
				this.abortController = new AbortController();

				// 准备API URL（Phase 2: apiUrl 已由 preset 统一设置，不再需要手动切代理 URL）
				let effectiveApiUrl = this.config.apiUrl;

				// 缓冲变量
				let pendingContent = '';
				let pendingReasoning = '';
				let pendingUsage = null;
				
				// 创建节流更新函数
				// UI更新频率：1000ms (1fps) - 根据用户要求降低频率
				const throttledUIUpdate = throttle(() => {
					if (pendingContent) assistantMessage.content = pendingContent;
					if (pendingReasoning) assistantMessage.reasoning_content = pendingReasoning;
					if (pendingUsage) assistantMessage.usage = pendingUsage;
					
					// 强制更新视图
					this.chat.messages = [...this.chat.messages];
					
					// 滚动到底部
					if (this.throttledScroll) {
						this.throttledScroll();
					}
				}, 1000);

				// 保存频率：2000ms (2秒一次)
				const throttledSave = throttle(() => {
					this.$emit('update-chat');
				}, 2000);
				
				// 调用AI
				const aiResult = await callAiModel({
					provider: this.config.provider,
					apiUrl: effectiveApiUrl,
					apiKey: this.config.apiKey,
					model: this.config.model,
					messages: this.chat.messages.slice(0, -1), // 不包括占位消息
					temperature: this.config.temperature,
					maxTokens: this.config.maxTokens,
					signal: this.abortController.signal,
					featurePassword: this.config.featurePassword,
					isBackendProxy: this.isBackendProxy,
					geminiReasoningEffort: this.config.geminiReasoningEffort,
					promptCacheTtl: this.config.promptCacheTtl,
					requestFormat: this.config.requestFormat || 'auto',
					responsesTools: this.config.responsesTools || [],
					activePresetId: this.config.activePresetId || '',
					onChunk: (chunk) => {
						// 首个 chunk = 服务端开始生成响应 ≈ 官方「response begins」，
						// 此刻启动缓存倒计时，与 TTL 计时起点对齐。
						if (!cacheCountdownStarted && cacheTtl === '5m') {
							cacheCountdownStarted = true;
							this.$emit('start-cache-countdown');
						}
						// 更新缓冲变量
						if (chunk.content !== undefined) {
							pendingContent = chunk.content;
						}
						if (chunk.reasoning_content !== undefined) {
							pendingReasoning = chunk.reasoning_content;
						}
						if (chunk.usage) {
							pendingUsage = chunk.usage;
						}

						// 触发节流更新
						throttledUIUpdate();
						throttledSave();
					}
				});

				// 确保最后的内容被更新
				if (pendingContent) assistantMessage.content = pendingContent;
				if (pendingReasoning) assistantMessage.reasoning_content = pendingReasoning;
				if (pendingUsage) assistantMessage.usage = pendingUsage;
				if (aiResult?.usage) assistantMessage.usage = aiResult.usage;
				this.chat.messages = [...this.chat.messages];
				this.$emit('update-chat');

				console.log('[StandardChatMode] Message sent successfully');
				
				// 如果是第一条消息，自动生成标题
				if (this.chat.messages.length === 2 && this.chat.title === '新对话') {
					this.generateChatTitle(userMessage.content);
				}
				
			} catch (error) {
				console.error('[StandardChatMode] Error sending message:', error);
				const hasAssistantContent = Boolean(assistantMessage.content || assistantMessage.reasoning_content);
				if (!hasAssistantContent) {
					assistantMessage.content = error.name === 'AbortError' ? '已取消，未生成更多内容。' : '消息中断，未生成更多内容。';
				}
				this.chat.messages = [...this.chat.messages];
				if (error.name === 'AbortError') {
					this.errorMessage = '已取消';
				} else {
					this.errorMessage = error.message || '发送失败，请重试';
				}
				
				// 恢复输入
				this.inputMessage = inputText;
			} finally {
				this.isLoading = false;
				this.isTyping = false;
				this.abortController = null;
				this.$emit('update-chat');
			}
		},
		handleCancel() {
			// 取消请求逻辑
			if (this.abortController) {
				this.abortController.abort();
			}
		},
		focus() {
			if (this.$refs.inputRef) {
				this.$refs.inputRef.focus();
			}
		},
		scrollToBottom() {
			this.$nextTick(() => {
				let container = this.$refs.container;
				if (container && container.$el) container = container.$el;
				if (!container) return;
				
				if (this.isAtBottom) {
					container.scrollTop = container.scrollHeight;
				}
			});
		},
		scrollToBottomManual() {
			const container = this.$refs.container;
			if (container) {
				const el = container.$el || container;
				el.scrollTop = el.scrollHeight;
				this.isAtBottom = true;
			}
		},
		generateChatTitle(firstMessage) {
			this.chat.title = autoTitleFromFirstUserContent(firstMessage);
			this.$emit('update-chat');
		},
		scrollByPercent(percent) {
			let container = this.$refs.container;
			if (container && container.$el) container = container.$el;
			if (!container) return;
			const clamped = Math.min(Math.max(percent, 0), 100);
			const maxScroll = container.scrollHeight - container.clientHeight;
			container.scrollTop = maxScroll <= 0 ? 0 : (maxScroll * clamped) / 100;
			this.emitScrollState();
			console.log('[StandardChatMode] Scroll percent', { percent: clamped });
		},
		scrollToMessageIndex(index) {
			let container = this.$refs.container;
			if (container && container.$el) container = container.$el;
			if (!container) return;
			const count = this.messages.length;
			if (!count) return;
			const targetIndex = Math.min(Math.max(parseInt(index, 10) || 1, 1), count) - 1;
			const selector = `.message-bubble[data-message-index="${targetIndex}"]`;
			const target = container.querySelector(selector);
			if (target) {
				container.scrollTop = target.offsetTop;
				this.emitScrollState();
				console.log('[StandardChatMode] Scroll index', { target: targetIndex + 1, total: count });
			}
		},
		showTitleReminderForMessage(message, index) {
			if (!message || message.role !== 'assistant') return false;
			if (this.isCurrentChatTitleManuallyEdited) return false;
			if (index === this.messages.length - 1 && this.isTyping) return false;
			const lastAssistantIndex = this.findLastAssistantMessageIndex();
			return index === lastAssistantIndex;
		},
		findLastAssistantMessageIndex() {
			for (let i = this.messages.length - 1; i >= 0; i--) {
				if (this.messages[i]?.role === 'assistant') {
					return i;
				}
			}
			return -1;
		},
		handleRequestEditCurrentChatTitle() {
			if (!this.chat?.id) return;
			console.log('[StandardChatMode] 用户点击快捷修改对话标题', { chatId: this.chat.id });
			this.$emit('request-edit-current-chat-title');
		},
		toggleMessageCollapse(index) {
			if (this.messages[index]) {
				// 切换折叠状态
				// 注意：这里直接修改 messages 对象，由于 messages 是 props.chat.messages 的引用，
				// 所以实际上修改了 chat 数据。
				// 然后触发 update-chat 事件通知 AppCore 保存
				this.messages[index].isCollapsed = !this.messages[index].isCollapsed;
				this.$emit('update-chat');
			}
		},
		getScrollStats() {
			let container = this.$refs.container;
			if (container && container.$el) container = container.$el;
			if (!container) {
				return { percent: 0 };
			}
			const maxScroll = container.scrollHeight - container.clientHeight;
			const percent = maxScroll > 0 ? (container.scrollTop / maxScroll) * 100 : 0;
			return { percent: Math.min(Math.max(percent, 0), 100) };
		}
	}
};
</script>

<style scoped>
.standard-chat-mode {
	display: flex;
	flex-direction: column;
	height: 100%;
	overflow: hidden;
	position: relative;
}

.message-list {
	flex: 1;
	overflow-y: auto;
	overflow-x: hidden;
	padding: 1.25rem;
	padding-bottom: calc(1.25rem + env(safe-area-inset-bottom));
}

.message-list::-webkit-scrollbar {
	width: 8px;
}

.message-list::-webkit-scrollbar-track {
	background: var(--scrollbar-track);
	border-radius: 4px;
}

.message-list::-webkit-scrollbar-thumb {
	background: var(--scrollbar-thumb);
	border-radius: 4px;
}

.message-list::-webkit-scrollbar-thumb:hover {
	background: var(--scrollbar-thumb-hover);
}

.typing-indicator {
	display: flex;
	gap: 4px;
}

.dot {
	width: 8px;
	height: 8px;
	background-color: #999;
	border-radius: 50%;
	animation: typing 1.4s infinite;
}

.title-reminder {
	background: var(--bg-card);
	border: 1px solid var(--border-color);
	color: var(--text-main);
	box-shadow: 0 1px 2px 0 rgba(0, 0, 0, 0.05);
}

@keyframes typing {
	0%, 60%, 100% {
		transform: translateY(0);
		opacity: 0.7;
	}
	30% {
		transform: translateY(-10px);
		opacity: 1;
	}
}

@media (max-width: 768px) {
	.message-list {
		padding: 0.75rem;
	}
}

@media (max-width: 480px) {
	.message-list {
		padding: 0.5rem;
	}
	
	.message-list::-webkit-scrollbar {
		width: 4px;
	}
}
</style>


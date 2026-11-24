<!--
	微内核主应用
	负责插件加载、路由管理、全局状态管理
-->
<template>
	<div class="app-container flex overflow-hidden">
		<transition name="boot-overlay-fade">
			<div v-if="isBootLoading" class="boot-overlay" aria-live="polite">
				<div class="boot-overlay-panel">
					<div class="boot-moon"></div>
					<div class="boot-title">与AI的睡前故事 2</div>
					<div class="boot-subtitle">{{ bootLoadingText }}</div>
					<div class="boot-spinner" aria-hidden="true"></div>
				</div>
			</div>
		</transition>

		<Transition name="pwa-banner">
			<div v-if="pwaUpdate.available" class="pwa-update-banner" role="alert">
				<span>✨ 发现新版本，点击更新体验最新功能</span>
				<button
					type="button"
					class="pwa-update-btn"
					:disabled="pwaUpdate.updating"
					@click="doPwaRefresh"
				>
					{{ pwaUpdate.updating ? '更新中…' : '立即更新' }}
				</button>
			</div>
		</Transition>

		<ChatSidebar
			v-model="showSidebar"
			:chat-history="chatHistory"
			@choose-space="chooseSpace"
			@disconnect-space="disconnectSpace"
			:current-chat-id="currentChatId"
			:archive-index="archiveIndex"
			@create-new-chat="createNewChat"
			@switch-chat="switchChat"
			@delete-chat="deleteChat"
			@update-title="changeChatTitle"
			@open-external-link="openExternalLink"
			@archive-chat="archiveChat"
			@restore-chat="restoreChat"
			@delete-archived-chat="deleteArchivedChat"
		/>

		<div class="main-content flex-1 flex flex-col min-w-0 relative">
			<div class="top-bar-container flex-shrink-0">
				<HeaderBar
					:title="currentChat?.title || '与AI的睡前故事 2'"
					:mode-name="activeModeName"
					:is-locked="isModeLocked"
					:can-export="!isCurrentChatLocked && !!currentChat?.messages?.length"
					@toggle-sidebar="toggleSidebar"
					@toolbox-command="handleToolboxCommand"
					@export-pdf="exportToPDF"
					@open-settings="showSettings = true"
				/>
				
				<div v-if="!isModeLocked" class="mode-selector p-2 border-b border-gray-200 bg-white">
					<el-select 
						v-model="activeMode" 
						placeholder="选择模式"
						@change="handleModeChange"
						class="w-full md:w-64"
					>
						<el-option
							v-for="mode in availableModes"
							:key="mode.id"
							:label="mode.name"
							:value="mode.id"
						>
							<span class="flex items-center">
								<el-icon class="mr-2">
									<component :is="mode.icon" />
								</el-icon>
								{{ mode.name }}
							</span>
						</el-option>
					</el-select>
				</div>

				<ModelSelector
					:selected-model="model"
					:models="models"
					:prompt-cache-ttl="promptCacheTtl"
					:cache-available="promptCacheAvailable"
					:cache-unavailable-reason="promptCacheUnavailableReason"
					@update:model="model = $event; saveModel()"
					@update:prompt-cache-ttl="onPromptCacheTtlChange"
				/>
			</div>

			<div class="plugin-container flex-1 overflow-hidden">
				<component
					v-if="currentModeComponent && !isCurrentChatLocked && currentChat"
					:is="currentModeComponent"
					:config="modeConfig"
					:chat="currentChat"
					@open-settings="showSettings = true"
					@focus-input="focusInput"
					@open-script-panel="showScriptPanel = true"
					@copy-message="copyMessage"
					@edit-message="enableEditMessage"
					@regenerate-message="confirmRegenerateMessage"
					@delete-message="confirmDeleteMessage"
					@toggle-reasoning="toggleReasoning"
					@toggle-message-collapse="toggleMessageCollapse"
					@update-chat="scheduleChatSave"
					@scroll-bottom-changed="showScrollToBottom = $event"
					@scroll-progress="onScrollProgress"
					@fork-chat="forkChatAt"
					@set-cache-breakpoint="setCacheBreakpoint"
					@request-edit-current-chat-title="requestEditCurrentChatTitle"
					@start-cache-countdown="startCacheCountdown"
					ref="currentMode"
				/>
				<div v-else-if="!currentChat" class="p-4"><el-button @click="createNewChat">新建对话</el-button></div>
				<div v-else-if="isCurrentChatLocked" class="chat-locked-view">
					<div class="chat-locked-panel">
						<div class="chat-locked-title">此对话已锁定</div>
						<div class="chat-locked-subtitle">内容已隐藏，请输入屏幕锁密码解锁</div>
						<div class="chat-locked-note">屏幕锁仅隐藏界面，不加密内容</div>
					<SecretTextInput
						v-model="unlockPasswordInput"
						placeholder="请输入屏幕锁密码"
						field-name="bs2-field-d"
						@enter="unlockCurrentChat"
					/>

						<div class="chat-locked-actions">
							<el-button type="primary" @click="unlockCurrentChat">解锁对话</el-button>
							<el-button @click="unlockPasswordInput = ''">清空</el-button>
						</div>
					</div>
				</div>
			</div>

			<button
				v-if="showScrollToBottom && !isCurrentChatLocked"
				@click="scrollToBottomManual"
				class="scroll-to-bottom-btn"
				:class="{ 'mobile': !isDesktop }"
				title="滚动到底部"
			>
				<svg xmlns="http://www.w3.org/2000/svg" class="h-6 w-6 text-gray-700" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
					<path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" />
				</svg>
			</button>

			<!-- 5分钟缓存倒计时：点击填入“谢谢” -->
			<CacheCountdown
				v-if="!isCurrentChatLocked"
				class="cache-countdown-float"
				:class="{ 'mobile': !isDesktop }"
				:active="cacheCountdownActive"
				:remaining="cacheCountdownRemaining"
				@click="onCacheCountdownClick"
			/>
		</div>
	</div>

	<!-- 设置抽屉 -->
	<SettingsDrawer
		v-model="showSettings"
		:active-preset-id="activePresetId"
		:api-key="apiKey"
		:feature-password="featurePassword"
		:temperature="temperature"
		:max-tokens="maxTokens"
		:model="model"
		:default-hide-reasoning="defaultHideReasoning"
		:auto-collapse-reasoning="autoCollapseReasoning"
		:models="models"
		:gemini-reasoning-effort="geminiReasoningEffort"
		:request-format="requestFormat"
		:responses-tools="responsesTools"
		:chat-count="chatHistory.length"
		:archive-count="archiveIndex.length"
		@switch-preset="switchPreset($event)"
		@update:api-key="apiKey = $event; saveApiKey()"
		@update:featurePassword="featurePassword = $event; saveFeaturePassword()"
		@update:proxyBaseUrl="onProxyBaseUrlChanged($event)"
		@models-fetched="onModelsFetched($event)"
		@update:temperature="temperature = $event; saveTemperature()"
		@update:max-tokens="maxTokens = $event; saveMaxTokens()"
		@update:model="model = $event; saveModel()"
		@update:default-hide-reasoning="defaultHideReasoning = $event; saveDefaultHideReasoning()"
		@update:auto-collapse-reasoning="autoCollapseReasoning = $event; saveAutoCollapseReasoning()"
		@update:gemini-reasoning-effort="geminiReasoningEffort = $event; saveGeminiReasoningEffort()"
		@update:request-format="onRequestFormatChange"
		@update:responses-tools="onResponsesToolsChange"
		@create-custom-preset="onCreateCustomPreset($event)"
		@update-custom-preset="onUpdateCustomPreset($event)"
		@delete-custom-preset="onDeleteCustomPreset($event)"
		@export-chat-archive="exportChatArchive"
		@export-current-chat-archive="exportCurrentChatArchive"
		@export-recent-chat-archive="exportRecentChatArchive"
		@export-chat-titles="exportChatTitles"
		@export-archived-chats="exportArchivedChats"
		@export-full-backup="exportFullBackup"
		@repair-chat-data="repairChatData"
		@import-chat-archive="importChatArchive"
		@archive-old-chats="archiveOldChats"
		@clear-all-chats="clearAllChats"
		@show-author-info="showAuthorInfo = true"
		@show-changelog="showChangelog = true"
		@force-migrate="forceMigrate"
	/>

	<!-- 其他对话框 -->
	<AuthorDialog v-model="showAuthorInfo" />
	<ChangelogDialog v-model="showChangelog" />
	<ScriptSelector v-model="showScriptPanel" :scripts="scripts" @script-selected="selectScript" />
	<LocalScriptEditor v-model="showLocalScriptEditor" @script-selected="selectScript" />
	<EditMessageDialog
		v-model="showEditDialog"
		:content="editingMessage.content"
		@update:content="editingMessage.content = $event"
		@save="saveEditedMessageDialog"
	/>
	<TxtNovelExporter v-model="showTxtNovelExporter" :chat="currentChat" />
	<MarkdownTool v-model="showMarkdownTool" />
	<ScrollNavigator
		v-model="showScrollNavigator"
		:total-messages="messageCount"
		:current-percent="currentScrollPercent"
		@scroll-percent="scrollByPercent"
		@scroll-index="scrollToMessageIndex"
	/>

	<!-- 隐藏的文件上传控件 -->
	<input
		type="file"
		ref="importFile"
		style="display: none;"
		accept=".json"
		@change="handleImportFile"
	/>
</template>

<script>
import { cloudSpace, selectSpace, forgetSpace } from './cloud/space.js';
import { cloudStorage } from './cloud/cache.js';
import { startSync } from './cloud/controller.js';
import { ChatDotRound, Trophy, Picture } from '@element-plus/icons-vue';
import { pluginSystem } from '@/core/pluginSystem';
import { registerAllModes, getAllModes } from '@/modes';
import { registerAllTools } from '@/tools';
import { migrateOldApiKeys } from '@/utils/keyManager';
import ChatSidebar from './components/ChatSidebar.vue';
import HeaderBar from './components/HeaderBar.vue';
import ModelSelector from './components/ModelSelector.vue';
import SettingsDrawer from './components/SettingsDrawer.vue';
import { pwaUpdateState } from './utils/pwaUpdate.js'
import SecretTextInput from './components/SecretTextInput.vue';
import AuthorDialog from './components/AuthorDialog.vue';

import ChangelogDialog from './components/ChangelogDialog.vue';
import EditMessageDialog from './components/EditMessageDialog.vue';
import ScriptSelector from './components/ScriptSelector.vue';
import LocalScriptEditor from './components/LocalScriptEditor.vue';
import TxtNovelExporter from './components/TxtNovelExporter.vue';
import MarkdownTool from './components/MarkdownTool.vue';
import ScrollNavigator from './components/ScrollNavigator.vue';
import CacheCountdown from '@/shared/components/CacheCountdown.vue';
import scripts from './config/scripts.js';
import { getPresetById, loadActivePresetId } from './config/presets';
import { appCoreMethods } from './appCore/methods';
import { safeGetLocalStorage, safeParseJson, safeRemoveLocalStorage, safeSetLocalStorage } from '@/utils/localStorageSafe.js';
import { generateTabId, getMultiTabChannel, findOtherTabHoldingChat, clearTabHeartbeat, HEARTBEAT_INTERVAL_MS } from '@/utils/multiTabSync';
import { DEFAULT_MAX_TOKENS, normalizeMaxTokens } from '@/utils/tokenLimits.js';
import { mergeImportedChats, parseArchiveJson } from '@/utils/archive.js';
import { normalizeAndRepairChats } from '@/utils/chatData';
import {
	getPromptCacheAvailability,
	normalizeRequestFormatPref
} from '@/utils/requestFormat.js';
import { normalizeResponsesTools } from '@/utils/responsesTools.js';


export default {
	name: 'AppCore',
	components: {

		ChatDotRound,
		Trophy,
		Picture,
		ChatSidebar,
		HeaderBar,
		ModelSelector,
		SettingsDrawer,
		SecretTextInput,

		AuthorDialog,
		ChangelogDialog,
		EditMessageDialog,
		ScriptSelector,
		LocalScriptEditor,
		TxtNovelExporter,
		MarkdownTool,
		ScrollNavigator,
		CacheCountdown
	},
	data() {
		// 初始化提供商（兼容旧数据）
		let provider = safeGetLocalStorage('bs2_provider', 'gemini') || 'gemini';
		if (provider === 'deepseek') {
			provider = 'openai_compatible';
			safeSetLocalStorage('bs2_provider', provider, '旧供应商迁移');
		}

		// 迁移旧的API密钥
		const oldApiKey = safeGetLocalStorage('bs2_deepseek_api_key', '');
		if (oldApiKey) {
			safeSetLocalStorage('bs2_openai_compatible_api_key', oldApiKey, '旧 API Key 迁移');
			safeRemoveLocalStorage('bs2_deepseek_api_key', '旧 API Key');
		}

		migrateOldApiKeys();

		return {
			// ── Phase 1B: Preset 驱动核心 ──
			activePresetId: loadActivePresetId() || '',

			// 核心状态
			activeMode: safeGetLocalStorage('bs2_active_mode', 'standard-chat') || 'standard-chat',

			availableModes: [],
			
			// AI配置（由 preset 驱动，initPresetMigration 会覆盖这些值）
			provider,
			model: safeGetLocalStorage('bs2_model', 'gemini-2.5-flash') || 'gemini-2.5-flash',
			models: [],
			temperature: parseFloat(safeGetLocalStorage('bs2_temperature', '1.0') || '1.0'),
			maxTokens: normalizeMaxTokens(safeGetLocalStorage('bs2_max_tokens', String(DEFAULT_MAX_TOKENS))),

			apiKey: '',
			apiUrl: '',

			isBackendProxy: false, // Phase 2: 由 preset.authMode === 'password' 派生
			featurePassword: safeGetLocalStorage('bs2_feature_password', '') || '',
			geminiReasoningEffort: safeGetLocalStorage('bs2_gemini_reasoning_effort', 'medium') || 'medium',
			promptCacheTtl: safeGetLocalStorage('bs2_prompt_cache_ttl', '') || '',
			requestFormat: normalizeRequestFormatPref(safeGetLocalStorage('bs2_request_format', 'auto')),
			responsesTools: normalizeResponsesTools(safeParseJson(safeGetLocalStorage('bs2_responses_tools', '[]'), [])),

			// 5分钟缓存倒计时（启用 5m 缓存并发送消息后启动）
			cacheCountdownEndsAt: 0,
			cacheCountdownRemaining: 0,

			
			// UI状态
			showSettings: false,
			showSidebar: window.innerWidth >= 768,
			isDesktop: window.innerWidth >= 768,
			showScrollToBottom: false,
			showAuthorInfo: false,
			showChangelog: false,
			showScriptPanel: false,
			showLocalScriptEditor: false,
			showMarkdownTool: false,
			showScrollNavigator: false,
			showEditDialog: false,
			showTxtNovelExporter: false,
			currentScrollPercent: 0,
			
			// 对话历史
			chatHistory: [],
			currentChatId: null,
			archiveIndex: [],
			verifiedProtectedChatId: null,
			unlockPasswordInput: '',
			importMode: null,

			// 其他
			scripts,
			defaultHideReasoning: safeParseJson(safeGetLocalStorage('bs2_default_hide_reasoning', 'false'), false),
			autoCollapseReasoning: safeParseJson(safeGetLocalStorage('bs2_auto_collapse_reasoning', 'true'), true),
			editingMessage: { index: null, content: '' },

			// 多页签协调：本页签唯一标识（用于心跳所有权与广播去重）
			tabId: generateTabId(),
			isBootLoading: true
		};
	},
	computed: {
		bootLoadingText() {
			return '正在加载会话数据';
		},
		currentChat() {
			return this.chatHistory.find(chat => chat.id === this.currentChatId);
		},
		messageCount() {
			return this.currentChat?.messages?.length || 0;
		},
		isModeLocked() {
			return this.messageCount > 0;
		},
		activeModeName() {
			return this.availableModes.find(mode => mode.id === this.activeMode)?.name || '未知模式';
		},
		isCurrentChatLocked() {
			return Boolean(
				this.currentChat?.protection?.enabled
				&& this.verifiedProtectedChatId !== this.currentChat?.id
			);
		},
		cacheCountdownActive() {
			return this.cacheCountdownEndsAt > 0;
		},
		currentModeComponent() {
			const mode = pluginSystem.getById(this.activeMode);
			return mode?.component || null;
		},
		currentPreset() {
			return getPresetById(this.activePresetId);
		},
		presetProtocol() {
			return this.currentPreset?.protocol === 'gemini' ? 'gemini' : 'openai';
		},
		promptCacheAvailability() {
			return getPromptCacheAvailability({
				requestFormatPref: this.requestFormat,
				model: this.model,
				isBackendProxy: this.isBackendProxy,
				protocol: this.presetProtocol
			});
		},
		promptCacheAvailable() {
			return this.promptCacheAvailability.available;
		},
		promptCacheUnavailableReason() {
			return this.promptCacheAvailability.reason;
		},
		effectiveRequestFormat() {
			return this.promptCacheAvailability.effectiveFormat;
		},
		modeConfig() {
			return {
				provider: this.provider,
				model: this.model,
				apiKey: this.apiKey,
				apiUrl: this.apiUrl,
				temperature: this.temperature,
				maxTokens: this.maxTokens,
				isBackendProxy: this.isBackendProxy,
				featurePassword: this.featurePassword,
				geminiReasoningEffort: this.geminiReasoningEffort,
				promptCacheTtl: this.promptCacheTtl,
				requestFormat: this.requestFormat,
				responsesTools: this.responsesTools,
				promptCacheAvailable: this.promptCacheAvailable,
				promptCacheUnavailableReason: this.promptCacheUnavailableReason,
				effectiveRequestFormat: this.effectiveRequestFormat,
				defaultHideReasoning: this.defaultHideReasoning,
				autoCollapseReasoning: this.autoCollapseReasoning,
				activePresetId: this.activePresetId,
				currentPreset: this.currentPreset,
				presetFeatures: this.currentPreset?.features || { imageOutput: false, reasoning: false },
				supportsImageOutput: Boolean(this.currentPreset?.features?.imageOutput)
			};
		},
		pwaUpdate() {
			return pwaUpdateState;
		}
	},
	watch: {
		promptCacheAvailable(available) {
			if (!available) {
				this.stopCacheCountdown();
			}
		}
	},
	async created() {
		console.log('[AppCore] 启动读档开始');
		// 注册所有插件和工具
		registerAllModes();
		registerAllTools();
		
		// 加载可用模式
		this.availableModes = getAllModes();
		
		// 设置默认激活模式
		if (!pluginSystem.getById(this.activeMode)) {
			console.log('[AppCore] Active mode unavailable, fallback to standard-chat:', this.activeMode);
			this.activeMode = 'standard-chat';
			safeSetLocalStorage('bs2_active_mode', this.activeMode, '当前模式');
		}

		pluginSystem.setActive(this.activeMode);
		
		// Phase 1B: Preset 迁移与初始化
		this.initPresetMigration();
		
		// 加载对话历史
		try {
			await this.loadChatHistory();
		} catch (error) {
			console.error('[AppCore] 初始化时加载聊天历史失败', error);
            if(!cloudSpace)this.createNewChat();else this.$message.error('云空间缓存未能载入，本机数据已保留');
		} finally {
			this.isBootLoading = false;
			console.log('[AppCore] 启动读档结束，进入主界面');
		}

		// 多页签协调：复制冲突检测 + 心跳所有权 + 广播实时同步
		if (cloudSpace) startSync(this); else this.initMultiTabSync();
	},
	mounted() {
		window.addEventListener('resize', this.handleResize);
		window.addEventListener('pagehide', this.persistChatOnPageHide);
		document.addEventListener('visibilitychange', this.persistChatOnVisibilityChange);
		window.addEventListener('bs2-pwa-offline-ready', this.onPwaOfflineReady);
		this.checkAndMigrateLegacyData();
	},
	unmounted() {
		window.removeEventListener('resize', this.handleResize);
		window.removeEventListener('pagehide', this.persistChatOnPageHide);
		document.removeEventListener('visibilitychange', this.persistChatOnVisibilityChange);
		document.removeEventListener('visibilitychange', this.onVisibilityFocus);
		window.removeEventListener('focus', this.onVisibilityFocus);
		window.removeEventListener('bs2-pwa-offline-ready', this.onPwaOfflineReady);
		if (this._chatSaveTimer) {
			clearTimeout(this._chatSaveTimer);
			this._chatSaveTimer = null;
		}
		if (this._heartbeatTimer) {
			clearInterval(this._heartbeatTimer);
			this._heartbeatTimer = null;
		}
		if (this._reconcileTimer) {
			clearTimeout(this._reconcileTimer);
			this._reconcileTimer = null;
		}
		clearTabHeartbeat(this.tabId);
		const channel = getMultiTabChannel();
		if (channel) channel.onmessage = null;
		this.stopCacheCountdown();
	},
	methods: {
		...appCoreMethods,
        async chooseSpace(next) {
            if (this.$refs.currentMode?.isLoading) { this.$message.info('请先停止生成或等待回复完成，再切换空间'); return false; }
            if(this._chatSaveTimer){clearTimeout(this._chatSaveTimer);this._chatSaveTimer=null;}
            try { await this.tryPersistChatHistory(this.chatHistory); await this._chatStorageQueue; }
            catch { this.$message.error('本机保存失败，已留在原空间');return false; }
            selectSpace(next);return true;
        },
        async disconnectSpace(){if(await this.chooseSpace(null))forgetSpace()},
        async refreshCloudView(){
            const prior=JSON.stringify(this.chatHistory);
            const [raw,index]=await Promise.all([cloudStorage.readHistoryRaw(),cloudStorage.loadArchiveIndex()]);
            if(this.$refs.currentMode?.isLoading||this._chatSaveTimer||prior!==JSON.stringify(this.chatHistory)){this._refreshCloudPending=true;return;}
            this._refreshCloudPending=false;
            const previous=this.currentChat;const next=JSON.parse(raw).sort((a,b)=>(b.createdAtMs||0)-(a.createdAtMs||0));
            cloudStorage.remember(next);this.archiveIndex=index;this.chatHistory=next;
            const chosen=next.find(c=>c.id===this.currentChatId)||next[0];
            if(!chosen||chosen.id!==previous?.id||JSON.stringify(chosen.protection)!==JSON.stringify(previous?.protection))this.verifiedProtectedChatId=null;
            if(chosen && (chosen.id!==this.currentChatId||chosen.mode!==this.activeMode))this.switchChat(chosen.id);
            else if(!chosen)this.currentChatId=null;
        },
		doPwaRefresh() {
			const refresh = pwaUpdateState.refresh;
			if (typeof refresh === 'function') refresh();
		},
		onPwaOfflineReady() {
			this.$message({ message: '本应用已支持离线使用', type: 'success', duration: 2500 });
		},
		async forceMigrate() {
			try {
				await this.$confirm(
					'此操作将重新连接旧站 (tobenot.top/migration-bs2) 并尝试拉取数据。<br><br><b>设置：</b>仅填补当前未设置的项，不会覆盖已有设置。<br><b>对话：</b>将与现有对话进行安全合并。<br><br>是否确认继续？',
					'重新拉取旧站数据',
					{
						confirmButtonText: '确认拉取',
						cancelButtonText: '取消',
						type: 'warning',
						dangerouslyUseHTMLString: true
					}
				);
				localStorage.removeItem('bs2_migration_done');
				this.checkAndMigrateLegacyData();
				this.$message({ message: '正在尝试重新拉取...', type: 'info', duration: 2000 });
			} catch (e) {
				// 用户取消
			}
		},
		checkAndMigrateLegacyData() {
			if (cloudSpace) return;
			const MIGRATION_FLAG_KEY = 'bs2_migration_done';
			const MIGRATION_ORIGIN = 'https://tobenot.top';
			const MIGRATION_BRIDGE_URL = 'https://tobenot.top/migration-bs2/recover-data.html';

			if (localStorage.getItem(MIGRATION_FLAG_KEY)) {
				return;
			}

			const iframe = document.createElement('iframe');
			iframe.style.display = 'none';
			iframe.src = MIGRATION_BRIDGE_URL;

			const migrationListener = (event) => {
				if (event.origin !== MIGRATION_ORIGIN) return;
				if (event.source !== iframe.contentWindow) return;

				const data = event.data;
				if (data && data.type === 'bs2_migration_empty') {
					localStorage.setItem(MIGRATION_FLAG_KEY, 'true');
					window.removeEventListener('message', migrationListener);
					console.log('[Migration] 旧站无数据');
				} else if (data && data.type === 'bs2_migration_data') {
					console.log('[Migration] 接收到旧站全量数据，准备导入...');
					const { snapshot, settingsSnapshot } = data.payload;
					this.importLegacyData(snapshot, settingsSnapshot);
					localStorage.setItem(MIGRATION_FLAG_KEY, 'true');
					window.removeEventListener('message', migrationListener);
				} else if (data && data.type === 'bs2_migration_error') {
					console.error('[Migration] 旧站读取失败:', data.error);
					window.removeEventListener('message', migrationListener);
				}
			};

			window.addEventListener('message', migrationListener);
			document.body.appendChild(iframe);
		},
		importLegacyData(snapshot, settingsSnapshot) {
			const ALLOWED_SETTING_KEYS = [
				'bs2_api_keys',
				'bs2_openai_compatible_api_key',
				'bs2_gemini_api_key',
				'deepseek_api_key',
				'gemini_api_key',
				'bs2_api_url',
				'bs2_api_url_openai',
				'bs2_api_url_gemini',
				'bs2_model',
				'bs2_temperature',
				'bs2_max_tokens',
				'bs2_feature_password',
				'bs2_gemini_reasoning_effort',
				'bs2_default_hide_reasoning',
				'bs2_auto_collapse_reasoning',
				'bs2_active_mode',
				'bs2_provider',
				'bs2_use_backend_proxy',
				'bs2_active_preset_id',
				'bs2_custom_presets'
			];

			let settingsImported = 0;

			if (settingsSnapshot && settingsSnapshot.localStorage) {
				for (const key of ALLOWED_SETTING_KEYS) {
					const value = settingsSnapshot.localStorage[key];
					if (typeof value === 'string' && localStorage.getItem(key) === null) {
						localStorage.setItem(key, value);
						settingsImported++;
					}
				}
			}

			if (settingsImported > 0) {
				// 重新加载可能被更新的设置
				migrateOldApiKeys();
				this.initPresetMigration();

				this.activeMode = safeGetLocalStorage('bs2_active_mode', this.activeMode);
				this.model = safeGetLocalStorage('bs2_model', this.model);
				this.temperature = parseFloat(safeGetLocalStorage('bs2_temperature', this.temperature));
				this.maxTokens = normalizeMaxTokens(safeGetLocalStorage('bs2_max_tokens', String(this.maxTokens)));
				this.featurePassword = safeGetLocalStorage('bs2_feature_password', this.featurePassword);
				this.geminiReasoningEffort = safeGetLocalStorage('bs2_gemini_reasoning_effort', this.geminiReasoningEffort);
				this.defaultHideReasoning = safeParseJson(safeGetLocalStorage('bs2_default_hide_reasoning', String(this.defaultHideReasoning)), this.defaultHideReasoning);
				this.autoCollapseReasoning = safeParseJson(safeGetLocalStorage('bs2_auto_collapse_reasoning', String(this.autoCollapseReasoning)), this.autoCollapseReasoning);
			}

			if (snapshot) {
				let importedData = null;
				try {
					// 复用 parseArchiveJson 的逻辑来规范化 snapshot
					importedData = parseArchiveJson(JSON.stringify(snapshot));
				} catch (e) {
					console.error('[Migration] 解析快照失败', e);
				}

				if (importedData && (importedData.chats?.length > 0 || importedData.isFullBackup)) {
					this.importMode = 'merge';
					if (importedData.isFullBackup) {
						this.handleFullBackupImport(importedData).then(() => {
							this.$message({
								message: `已自动从旧站找回对话和 ${settingsImported} 项设置！`,
								type: 'success',
								duration: 3000
							});
						});
					} else {
						const { chats } = importedData;
						const normalizedImported = normalizeAndRepairChats(chats).chats;
						mergeImportedChats(normalizedImported, this.chatHistory);
						const repairedMerged = normalizeAndRepairChats(this.chatHistory);
						this.chatHistory = repairedMerged.chats;
						if (!this.currentChatId && this.chatHistory.length > 0) {
							this.currentChatId = this.chatHistory[0].id;
							this.persistCurrentChatId(this.currentChatId);
						}
						this.saveChatHistory();
						this.$message({
							message: `已自动从旧站找回对话和 ${settingsImported} 项设置！`,
							type: 'success',
							duration: 3000
						});
					}
				} else if (settingsImported > 0) {
					this.$message({
						message: `已自动从旧站找回 API Key 等 ${settingsImported} 项设置！`,
						type: 'success',
						duration: 3000
					});
				}
			} else if (settingsImported > 0) {
				this.$message({
					message: `已自动从旧站找回 API Key 等 ${settingsImported} 项设置！`,
					type: 'success',
					duration: 3000
				});
			}
		},
		initMultiTabSync() {
			// 复制页签冲突：恢复出的当前对话若正被其它存活页签持有 → 自动新建，避免两窗口抢写同一对话
			if (this.currentChatId) {
				const holder = findOtherTabHoldingChat(this.currentChatId, this.tabId);
				if (holder) {
					console.warn('[AppCore] 当前对话被另一窗口持有，自动新建对话', { chatId: this.currentChatId, holder });
					this.createNewChat();
					this.$message({
						message: '该对话已在另一窗口打开，已为你新建一个对话，避免互相覆盖',
						type: 'warning',
						duration: 4000
					});
				}
			}

			// 心跳保活：持续声明本页签对当前对话的所有权（后台页签定时器被节流，TTL 过期即自动释放）
			this.refreshTabHeartbeat();
			this._heartbeatTimer = setInterval(() => this.refreshTabHeartbeat(), HEARTBEAT_INTERVAL_MS);

			// 回到前台时刷新心跳并补一次重读合并（后台期间的广播可能被丢弃）
			document.addEventListener('visibilitychange', this.onVisibilityFocus);
			window.addEventListener('focus', this.onVisibilityFocus);

			// 实时同步：其它页签保存后，重读 blob 合并到本页签内存
			const channel = getMultiTabChannel();
			if (!channel) return;
			channel.onmessage = (event) => {
				const msg = event.data;
				if (!msg || msg.type !== 'saved') return;
				if (msg.tabId && msg.tabId === this.tabId) return;
				this.scheduleReconcileFromStorage();
			};
		},
		onVisibilityFocus() {
			if (document.visibilityState === 'hidden') return;
			this.refreshTabHeartbeat();
			this.scheduleReconcileFromStorage();
		},
		persistChatOnPageHide() {
			if (!this.chatHistory?.length) return;
			console.log('[AppCore] 页面即将隐藏，执行对话持久化');
			if (this._chatSaveTimer) {
				clearTimeout(this._chatSaveTimer);
				this._chatSaveTimer = null;
			}
			this.saveChatHistory();
		},
		persistChatOnVisibilityChange() {
			if (document.visibilityState !== 'hidden') return;
			if (!this.chatHistory?.length) return;
			console.log('[AppCore] 页面进入后台，执行对话持久化');
			if (this._chatSaveTimer) {
				clearTimeout(this._chatSaveTimer);
				this._chatSaveTimer = null;
			}
			this.saveChatHistory();
		}
	}
};
</script>

<style src="./index.css"></style>

<style scoped>
.app-container {
	width: 100vw;
	height: 100vh;
	height: 100dvh;
	position: fixed;
	top: 0;
	left: 0;
}

.boot-overlay {
	position: absolute;
	inset: 0;
	z-index: 1200;
	display: flex;
	align-items: center;
	justify-content: center;
	background: radial-gradient(circle at top, #1d2a44 0%, #0b1220 58%, #04070d 100%);
}

.boot-overlay-panel {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: 0.875rem;
	color: #f3f4f6;
}

.boot-moon {
	width: 3.25rem;
	height: 3.25rem;
	border-radius: 9999px;
	background: radial-gradient(circle at 30% 30%, #f8fafc 0%, #cbd5e1 55%, #64748b 100%);
	box-shadow: 0 0 30px rgba(203, 213, 225, 0.25);
	animation: bootMoonPulse 1.6s ease-in-out infinite;
}

.boot-title {
	font-size: 1.125rem;
	letter-spacing: 0.04em;
}

.boot-subtitle {
	font-size: 0.875rem;
	opacity: 0.82;
}

.boot-spinner {
	width: 1.5rem;
	height: 1.5rem;
	border-radius: 9999px;
	border: 2px solid rgba(226, 232, 240, 0.35);
	border-top-color: #e2e8f0;
	animation: bootSpin 0.9s linear infinite;
}

.boot-overlay-fade-enter-active,
.boot-overlay-fade-leave-active {
	transition: opacity 0.1s ease;
}

.boot-overlay-fade-enter-from,
.boot-overlay-fade-leave-to {
	opacity: 0;
}

@keyframes bootMoonPulse {
	0%, 100% {
		transform: scale(1);
	}
	50% {
		transform: scale(1.04);
	}
}

@keyframes bootSpin {
	to {
		transform: rotate(360deg);
	}
}

.main-content {
	height: 100%;
	overflow: hidden;
}

.top-bar-container {
	z-index: 10;
	box-shadow: 0 2px 8px rgba(0, 0, 0, 0.05);
}

.plugin-container {
	position: relative;
	height: 100%;
}

.chat-locked-view {
	height: 100%;
	display: flex;
	align-items: center;
	justify-content: center;
	padding: 1.5rem;
	background: var(--bg-page);
}

.chat-locked-panel {
	width: 100%;
	max-width: 420px;
	background: var(--bg-card);
	border: 1px solid var(--border-color);
	border-radius: 0.75rem;
	padding: 1rem;
	display: flex;
	flex-direction: column;
	gap: 0.75rem;
}

.chat-locked-title {
	font-size: 1rem;
	color: var(--text-strong);
}

.chat-locked-subtitle {
	font-size: 0.875rem;
	color: var(--text-secondary);
}
.chat-locked-note {
	margin-top: 2px;
	font-size: 0.75rem;
	color: var(--text-weak);
}

.chat-locked-actions {
	display: flex;
	gap: 0.5rem;
}

.scroll-to-bottom-btn {
	position: absolute;
	bottom: 10rem;
	right: 2.5rem;
	width: 3rem;
	height: 3rem;
	background-color: var(--bg-elevated);
	border-radius: 9999px;
	box-shadow: 0 4px 6px rgba(0, 0, 0, 0.1);
	display: flex;
	align-items: center;
	justify-content: center;
	z-index: 40;
	transition: all 0.3s ease;
	border: none;
	cursor: pointer;
}

.scroll-to-bottom-btn:hover {
	background-color: var(--bg-elevated-hover);
	transform: translateY(-2px);
	box-shadow: 0 6px 12px rgba(0, 0, 0, 0.15);
}

.scroll-to-bottom-btn:active {
	transform: translateY(0);
	box-shadow: 0 2px 4px rgba(0, 0, 0, 0.1);
}

.scroll-to-bottom-btn.mobile {
	bottom: 8rem;
	right: 1rem;
	width: 2.75rem;
	height: 2.75rem;
}

/* 5分钟缓存倒计时浮层：与“滚动到底部”按钮对称，置于左下角 */
.cache-countdown-float,
:deep(.cache-countdown-float) {
	position: absolute;
	bottom: 10rem;
	left: 2.5rem;
	z-index: 40;
}

.cache-countdown-float.mobile,
:deep(.cache-countdown-float.mobile) {
	bottom: 8rem;
	left: 1rem;
}

@media (max-width: 768px) {
	.mode-selector {
		padding: 0.5rem;
	}
	
	.scroll-to-bottom-btn {
		bottom: 7rem;
		right: 1rem;
		width: 2.5rem;
		height: 2.5rem;
	}
}

@media (min-width: 768px) {
	.main-content {
		border-left: 1px solid var(--border-color);
	}
}
.pwa-update-banner {
	position: fixed;
	top: 64px;
	left: 50%;
	transform: translateX(-50%);
	z-index: 3000;
	display: flex;
	align-items: center;
	gap: 12px;
	padding: 10px 16px;
	background: var(--bg-card, #fff);
	border: 1px solid var(--border-color);
	border-radius: 12px;
	box-shadow: 0 6px 24px rgba(0, 0, 0, 0.18);
	font-size: 14px;
	color: var(--text-strong);
	max-width: 92vw;
}
.pwa-update-btn {
	border: none;
	background: var(--color-primary, #409eff);
	color: #fff;
	border-radius: 8px;
	padding: 6px 14px;
	font-size: 13px;
	cursor: pointer;
	flex-shrink: 0;
}
.pwa-update-btn:hover {
	opacity: 0.9;
}
.pwa-update-btn:disabled {
	opacity: 0.65;
	cursor: wait;
}
.pwa-banner-enter-active,
.pwa-banner-leave-active {
	transition: opacity 0.25s ease, transform 0.25s ease;
}
.pwa-banner-enter-from,
.pwa-banner-leave-to {
	opacity: 0;
	transform: translateX(-50%) translateY(-8px);
}
</style>

<style>
.reasoning-body.collapsed {
	display: none;
}
</style>


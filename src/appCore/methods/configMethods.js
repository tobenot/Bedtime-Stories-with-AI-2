import { pluginSystem } from '@/core/pluginSystem';
import {
	getPresetById,
	getPresetRuntimeBaseUrl,
	saveEditablePresetBaseUrl,
	listModelsForPreset,
	loadActivePresetId,
	saveActivePresetId,
	getSelectedModelForPreset,
	saveSelectedModelForPreset,
	resolvePresetIdFromOldConfig,
	createCustomPreset,
	updateCustomPreset,
	deleteCustomPreset,
	deleteSelectedModelForPreset,
	normalizeBaseUrl
} from '@/config/presets';
import {
	getApiKeyForPreset,
	saveApiKeyForPreset,
	migrateKeyToPresetBucket,

	deleteApiKeyForPresetBucket
} from '@/utils/keyManager';
import { fetchModelsFromServer } from '@/core/services/modelFetcher';
import { safeGetLocalStorage, safeParseJson, safeSetLocalStorage } from '@/utils/localStorageSafe.js';
import { normalizeMaxTokens } from '@/utils/tokenLimits.js';
import { normalizeRequestFormatPref } from '@/utils/requestFormat.js';
import {
	normalizeResponsesTools,
	RESPONSES_TOOLS_STORAGE_KEY
} from '@/utils/responsesTools.js';


const DEFAULT_OPENAI_BASE_URL = 'https://api.siliconflow.cn/v1';
const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

const MAX_MODEL_NAME_LENGTH = 1024;

function normalizeRuntimeModelName(model) {
	const value = String(model || '').trim();
	return value && value.length <= MAX_MODEL_NAME_LENGTH ? value : '';
}

export const configMethods = {

	resolveAvailableMode(modeId) {
		return pluginSystem.getById(modeId) ? modeId : 'standard-chat';
	},
	handleModeChange(modeId) {
		if (this.currentChat?.messages?.length > 0) {
			this.$message({
				message: '当前对话已有消息，无法切换模式。请创建新对话后再切换模式。',
				type: 'warning',
				duration: 3000
			});
			this.$nextTick(() => {
				this.activeMode = this.currentChat.mode || 'standard-chat';
			});
			return;
		}
		console.log('[AppCore] Mode changed to:', modeId);
		pluginSystem.setActive(modeId);
		safeSetLocalStorage('bs2_active_mode', modeId, '当前模式');
		this.stopCacheCountdown();
		if (this.currentChat) {

			this.currentChat.mode = modeId;
			this.saveChatHistory();
		}
	},

	/**
	 * 根据 activePresetId 设置所有运行时状态
	 * Phase 2: 不再设置 useBackendProxy / backendUrlDeepseek / backendUrlGemini
	 */
	applyCurrentPreset() {
		const preset = getPresetById(this.activePresetId);
		if (!preset) {
			console.warn('[AppCore] Preset not found:', this.activePresetId, '→ fallback to builtin_siliconflow');
			this.activePresetId = 'builtin_siliconflow';
			saveActivePresetId(this.activePresetId);
			return this.applyCurrentPreset();
		}

		const runtimeBaseUrl = getPresetRuntimeBaseUrl(preset);

		this.provider = preset.protocol === 'gemini' ? 'gemini' : 'openai_compatible';
		this.apiUrl = runtimeBaseUrl;
		this.isBackendProxy = preset.authMode === 'password';

		this.models = listModelsForPreset(this.activePresetId);

		const savedModel = getSelectedModelForPreset(this.activePresetId);
		if (savedModel) {
			this.model = savedModel;
		} else if (this.models.length > 0 && !this.models.includes(this.model)) {
			this.model = this.models[0];
		}

		if (preset.authMode === 'password') {
			this.apiKey = '';
		} else {
			migrateKeyToPresetBucket(this.activePresetId, runtimeBaseUrl);
			this.apiKey = getApiKeyForPreset(this.activePresetId, runtimeBaseUrl);
		}

		console.log('[AppCore] Applied preset:', this.activePresetId, '→', {
			provider: this.provider,
			apiUrl: this.apiUrl,
			model: this.model,
			isProxy: this.isBackendProxy
		});

		// 异步拉取远端模型列表（不阻塞 UI，静默更新）
		if (preset.isBuiltin && !preset.editableBaseUrl && preset.id !== 'builtin_local' && !preset.externalModelCatalogUrl) this.tryFetchModelsForCurrentPreset();
	},

	/**
	 * 尝试从远端拉取当前预设的模型列表
	 * - 仅对 OpenAI 兼容协议 + 非代理预设生效
	 * - 拉取成功后替换当前 models 列表
	 * - 拉取失败则静默保留静态列表
	 */
	async tryFetchModelsForCurrentPreset() {
		const presetId = this.activePresetId;
		const preset = getPresetById(presetId);
		if (!preset) return;

		// 代理预设（password 模式）不走 /models 端点
		if (preset.authMode === 'password') return;

		// Gemini 直连协议的 /models 端点格式不同，暂不支持
		if (preset.protocol === 'gemini') return;

		const runtimeBaseUrl = getPresetRuntimeBaseUrl(preset);
		const apiKey = getApiKeyForPreset(presetId, runtimeBaseUrl);

		console.log('[AppCore] Auto-fetching models for preset:', presetId);

		const result = await fetchModelsFromServer(runtimeBaseUrl, apiKey, { timeout: 10000 });

		// 如果在拉取期间用户已经切换了预设，忽略结果
		if (this.activePresetId !== presetId) {
			console.log('[AppCore] Preset changed during fetch, discarding result');
			return;
		}

		if (result.success && result.models.length > 0) {
			const currentModel = this.model;
			this.models = result.models;

			// 保持当前选中的模型（如果还在新列表中，或者不在列表中也允许 allow-create）
			if (currentModel && result.models.includes(currentModel)) {
				this.model = currentModel;
			} else if (currentModel) {
				// 用户之前手动选的模型不在新列表里，保留用户选择（因为 el-select 支持 allow-create）
				this.model = currentModel;
			}

			console.log(`[AppCore] Auto-fetched ${result.models.length} models for preset:`, presetId);
		} else {
			console.log('[AppCore] Auto-fetch models failed (keeping static list):', result.error || 'unknown');
		}
	},

	switchPreset(presetId) {
		const currentModel = normalizeRuntimeModelName(this.model);
		if (this.activePresetId && currentModel) {
			saveSelectedModelForPreset(this.activePresetId, currentModel);
		}

		this.activePresetId = presetId;
		saveActivePresetId(presetId);
		this.applyCurrentPreset();
	},


	initPresetMigration() {
		const existingPresetId = loadActivePresetId();

		if (existingPresetId && getPresetById(existingPresetId)) {
			this.activePresetId = existingPresetId;
			console.log('[AppCore] Loaded existing activePresetId:', existingPresetId);
		} else {
			const oldProvider = safeGetLocalStorage('bs2_provider', 'gemini') || 'gemini';
			const oldUseProxy = safeParseJson(safeGetLocalStorage('bs2_use_backend_proxy', 'true'), true);
			const oldApiUrl = oldProvider === 'gemini'
				? (safeGetLocalStorage('bs2_api_url_gemini', '') || safeGetLocalStorage('bs2_api_url', '') || DEFAULT_GEMINI_BASE_URL)
				: (safeGetLocalStorage('bs2_api_url_openai', '') || safeGetLocalStorage('bs2_api_url', '') || DEFAULT_OPENAI_BASE_URL);


			const resolvedId = resolvePresetIdFromOldConfig({
				provider: oldProvider === 'deepseek' ? 'openai_compatible' : oldProvider,
				useBackendProxy: oldUseProxy,
				apiUrl: oldApiUrl
			});

			this.activePresetId = resolvedId;
			saveActivePresetId(resolvedId);

			const oldModel = normalizeRuntimeModelName(safeGetLocalStorage('bs2_model', ''));

			if (oldModel) {
				saveSelectedModelForPreset(resolvedId, oldModel);
			}


			console.log('[AppCore] Migrated from old config → activePresetId:', resolvedId);
		}

		this.applyCurrentPreset();
	},

	saveModel() {
		const model = normalizeRuntimeModelName(this.model);
		if (!model) return;
		safeSetLocalStorage('bs2_model', model, '当前模型');

		if (this.activePresetId) {
			saveSelectedModelForPreset(this.activePresetId, model);
		}
	},

	saveApiKey() {
		if (!this.activePresetId) return;
		saveApiKeyForPreset(this.activePresetId, this.apiKey);
	},

	saveFeaturePassword() {
		safeSetLocalStorage('bs2_feature_password', this.featurePassword, '功能密码');
	},

	showPasswordTip(password, label = '密码') {
		const text = typeof password === 'string' ? password.trim() : '';
		if (!text) {
			return;
		}
		this.$message({
			message: `${label}：${text}`,
			type: 'info',
			duration: 3500,
			showClose: true
		});
	},
	saveDefaultHideReasoning() {
		safeSetLocalStorage('bs2_default_hide_reasoning', JSON.stringify(Boolean(this.defaultHideReasoning)), '默认隐藏思考');
	},
	saveAutoCollapseReasoning() {
		safeSetLocalStorage('bs2_auto_collapse_reasoning', JSON.stringify(Boolean(this.autoCollapseReasoning)), '自动折叠思考');
	},
	saveMaxTokens() {
		this.maxTokens = normalizeMaxTokens(this.maxTokens);
		safeSetLocalStorage('bs2_max_tokens', this.maxTokens.toString(), '最大长度');
	},
	
	saveTemperature() {
		safeSetLocalStorage('bs2_temperature', this.temperature.toString(), '温度');
	},

	saveGeminiReasoningEffort() {
		safeSetLocalStorage('bs2_gemini_reasoning_effort', this.geminiReasoningEffort, 'Gemini 思考强度');
	},

	/**
	 * 提示词缓存开关：''=关闭 / '5m'=5分钟 / '1h'=1小时
	 * 仅 Anthropic Messages 路径实际注入；不可用时 UI 禁用，偏好值仍保留。
	 */
	onPromptCacheTtlChange(value) {
		this.promptCacheTtl = value || '';
		safeSetLocalStorage('bs2_prompt_cache_ttl', this.promptCacheTtl, '提示词缓存');
	},
	savePromptCacheTtl() {
		safeSetLocalStorage('bs2_prompt_cache_ttl', this.promptCacheTtl, '提示词缓存');
	},

	/**
	 * API 格式偏好：auto | chat_completions | anthropic_messages
	 */
	onRequestFormatChange(value) {
		const next = normalizeRequestFormatPref(value);
		if (next === this.requestFormat) return;
		console.log('[AppCore] Request format changed:', this.requestFormat, '→', next);
		this.requestFormat = next;
		safeSetLocalStorage('bs2_request_format', this.requestFormat, 'API 格式');
		if (!this.promptCacheAvailable) {
			this.stopCacheCountdown();
		}
	},
	saveRequestFormat() {
		safeSetLocalStorage('bs2_request_format', this.requestFormat, 'API 格式');
	},

	onResponsesToolsChange(value) {
		const next = normalizeResponsesTools(value);
		const prev = normalizeResponsesTools(this.responsesTools);
		if (next.length === prev.length && next.every((t, i) => t === prev[i])) return;
		console.log('[AppCore] Responses tools changed:', prev, '→', next);
		this.responsesTools = next;
		safeSetLocalStorage(RESPONSES_TOOLS_STORAGE_KEY, JSON.stringify(this.responsesTools), 'Responses 工具');
	},
	saveResponsesTools() {
		safeSetLocalStorage(RESPONSES_TOOLS_STORAGE_KEY, JSON.stringify(normalizeResponsesTools(this.responsesTools)), 'Responses 工具');
	},


	/**
	 * 代理预设 baseUrl 变更（从 SettingsDrawer 的代理地址输入框触发）
	 */
	onProxyBaseUrlChanged(newUrl) {
		const preset = getPresetById(this.activePresetId);
		if (!preset || !preset.editableBaseUrl) return;

		saveEditablePresetBaseUrl(this.activePresetId, newUrl);

		// 只同步当前运行时 URL，不执行完整 preset 重算
		if (this.activePresetId === preset.id) {
			this.apiUrl = normalizeBaseUrl(newUrl) || getPresetRuntimeBaseUrl(preset);
		}
	},

	/**
	 * 从设置面板拉取到的模型列表写回运行时（并静默保存选中模型）
	 */
	onModelsFetched(models) {
		const list = Array.isArray(models) ? models.map(m => String(m || '').trim()).filter(Boolean) : [];
		if (list.length === 0) return;
		this.models = list;
		if (this.model && list.includes(this.model)) {
			return;
		}
		this.model = list[0];
		this.$message({ message: `已从服务器拉取 ${list.length} 个模型`, type: 'success', duration: 2000 });
	},

	/**
	 * 自定义预设 CRUD
	 */
	onCreateCustomPreset({ label, baseUrl, apiKey, models, features, affiliateUrl, apiKeyRequired }) {
		const preset = createCustomPreset({ baseUrl, label, models, features, affiliateUrl, apiKeyRequired });
		if (preset) {
			if (apiKey && apiKey.trim()) {
				saveApiKeyForPreset(preset.id, apiKey.trim(), getPresetRuntimeBaseUrl(preset));
			}
			this.switchPreset(preset.id);
			this.$message({ message: `预设「${preset.label}」已创建`, type: 'success' });
		}
	},

	onUpdateCustomPreset({ id, label, baseUrl, apiKey, models, features, affiliateUrl, apiKeyRequired }) {
		const updated = updateCustomPreset(id, { label, baseUrl, models, features, affiliateUrl, apiKeyRequired });
		if (updated) {
			if (apiKey !== undefined) {
				saveApiKeyForPreset(id, apiKey, getPresetRuntimeBaseUrl(updated));
			}
			if (this.activePresetId === id) {
				this.applyCurrentPreset();
			}
			this.$message({ message: `预设「${updated.label}」已更新`, type: 'success' });
		}
	},

	onDeleteCustomPreset(presetId) {
		const preset = getPresetById(presetId);
		const wasActive = this.activePresetId === presetId;
		if (wasActive) {
			this.switchPreset('builtin_siliconflow');
		}
		deleteCustomPreset(presetId);
		deleteSelectedModelForPreset(presetId);
		deleteApiKeyForPresetBucket(presetId, preset?.baseUrl || '');
		this.$message({ message: '预设已删除', type: 'success' });
	}
};

import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { VitePWA } from 'vite-plugin-pwa'
import path from 'path'

export default defineConfig({
	base: '/',
	plugins: [
		vue(),
		VitePWA({
			strategies: 'injectManifest',
			srcDir: 'src',
			filename: 'sw.js',
			registerType: 'prompt',
			injectRegister: null,
			includeAssets: ['logo.svg', 'apple-touch-icon.png'],
			manifest: {
				name: '与AI的睡前故事 2',
				short_name: '睡前故事 2',
				description: '无需注册的 AI 对话工具，支持多轮聊天、模型切换、本地会话管理，以及在兼容模型上控制 Prompt Cache。',
				theme_color: '#1E3A5F',
				background_color: '#f9fafb',
				display: 'standalone',
				lang: 'zh-CN',
				start_url: '/',
				scope: '/',
				icons: [
					{
						src: 'pwa-192x192.png',
						sizes: '192x192',
						type: 'image/png',
					},
					{
						src: 'pwa-512x512.png',
						sizes: '512x512',
						type: 'image/png',
					},
					{
						src: 'pwa-512x512.png',
						sizes: '512x512',
						type: 'image/png',
						purpose: 'maskable',
					},
				],
			},
			injectManifest: {
				globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2}'],
			},
		}),
	],
	server: {
		port: 3000
	},
	esbuild: {
		drop: ['console', 'debugger']
	},
	build: {
		outDir: 'dist',
		chunkSizeWarningLimit: 4096,
		rollupOptions: {
			output: {
				manualChunks: {
					vue: ['vue'],
					'element-plus': ['element-plus', '@element-plus/icons-vue'],
					markdown: ['markdown-it', 'highlight.js']
				}
			}
		}
	},
	resolve: {
		alias: {
			'@': path.resolve(__dirname, './src'),
		},
	}
})

import { defineConfig } from 'vitest/config'

// koishi 的 ESM 构建在 Node 24 下加载即报错（@koishijs/loader 的默认导出不是类），
// 而插件本身编译成 CJS，所以测试也走 require 解析到的 CJS 入口。
export default defineConfig({
    resolve: {
        alias: { koishi: require.resolve('koishi') }
    },
    test: {
        include: ['tests/**/*.test.ts'],
        environment: 'node',
        testTimeout: 20000
    }
})

/** 适配器编译/实例级超时覆盖（都可被 config.yml 的 timeouts 覆盖） */
export interface TimeoutDefaults {
    /** 预处理总预算 */
    prepareMs: number
    /** prepare 单步预算 */
    stepMs: number
    /** 合成首字节预算 */
    firstByteMs: number
}

export interface AdapterTimeouts {
    prepareMs?: number
    stepMs?: number
    firstByteMs?: number
}

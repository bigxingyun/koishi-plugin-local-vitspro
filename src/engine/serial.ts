/**
 * 实例级串行闸门：`prepare` 与 stateful 实例的整条请求都走这里。
 *
 * 纯内存、无定时器；释放顺序由 Promise 链保证（FIFO）。
 */
export class SerialGate {
    private tail: Promise<unknown> = Promise.resolve()
    private waiting = 0
    private running = false

    run<T>(task: () => Promise<T>): Promise<T> {
        this.waiting += 1
        const execute = this.tail.then(
            async () => {
                this.waiting -= 1
                this.running = true
                try {
                    return await task()
                } finally {
                    this.running = false
                }
            },
            async () => {
                this.waiting -= 1
                this.running = true
                try {
                    return await task()
                } finally {
                    this.running = false
                }
            }
        )

        // 保持链条不因失败中断
        this.tail = execute.catch(() => undefined)
        return execute
    }

    get busy(): boolean {
        return this.running || this.waiting > 0
    }

    get queued(): number {
        return this.waiting
    }
}

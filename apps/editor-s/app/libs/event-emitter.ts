export type StringKeyOf<T> = Extract<keyof T, string>
export type CallbackType<T extends Record<string, any>, EventName extends StringKeyOf<T>>
  = T[EventName] extends any[] ? T[EventName] : [T[EventName]]
export type CallbackFunction<T extends Record<string, any>, EventName extends StringKeyOf<T>> = (
  ...props: CallbackType<T, EventName>
) => any

export type EventHookPhase = "before" | "after"

export interface EventHookContext<
  EventName extends string = string,
  Args extends any[] = any[],
> {
  readonly event: EventName
  args: Args
  readonly cancelled: boolean
  cancel: () => void
}

export type EventHookHandler<
  T extends Record<string, any>,
  EventName extends StringKeyOf<T> | "*",
> = (
  ctx: EventHookContext<
    EventName extends "*" ? StringKeyOf<T> : EventName,
    EventName extends StringKeyOf<T> ? CallbackType<T, EventName> : any[]
  >
) => void

export interface EventProxy<T extends Record<string, any> = Record<string, any>> {
  readonly name?: string
  setup: (broker: EventEmitter<T>) => void | (() => void)
}

type InternalCallback = ((...args: any[]) => void) & { _original?: (...args: any[]) => void }

interface HookEntry {
  phase: EventHookPhase
  handler: (ctx: EventHookContext<any, any>) => void
}

/**
 * Decoupled Event Bus / Pub-Sub Broker with before/after hook interceptors
 * and external proxy module registration.
 */
export class EventEmitter<T extends Record<string, any> = Record<string, any>> {
  private callbacks: { [key: string]: InternalCallback[] } = {}
  private hooks: { [key: string]: HookEntry[] } = {}

  public on<EventName extends StringKeyOf<T>>(
    event: EventName,
    fn: CallbackFunction<T, EventName>,
  ): () => void {
    if (!this.callbacks[event]) {
      this.callbacks[event] = []
    }

    this.callbacks[event].push(fn)
    return () => this.off(event, fn)
  }

  public emit<EventName extends StringKeyOf<T>>(
    event: EventName,
    ...args: CallbackType<T, EventName>
  ): boolean {
    let cancelled = false
    const ctx: EventHookContext<EventName, CallbackType<T, EventName>> = {
      event,
      args: [...args] as CallbackType<T, EventName>,
      get cancelled() {
        return cancelled
      },
      cancel: () => {
        cancelled = true
      },
    }

    this.runHooks(event, "before", ctx)
    if (cancelled) {
      return false
    }

    const callbacks = this.callbacks[event]
    if (callbacks) {
      for (const callback of [...callbacks]) {
        callback.apply(this, ctx.args)
      }
    }

    this.runHooks(event, "after", ctx)
    return true
  }

  public off<EventName extends StringKeyOf<T>>(
    event: EventName,
    fn?: CallbackFunction<T, EventName>,
  ): this {
    const callbacks = this.callbacks[event]

    if (callbacks) {
      if (fn) {
        this.callbacks[event] = callbacks.filter(
          (callback) => callback !== fn && callback._original !== fn,
        )
      } else {
        delete this.callbacks[event]
      }
    }

    return this
  }

  public once<EventName extends StringKeyOf<T>>(
    event: EventName,
    fn: CallbackFunction<T, EventName>,
  ): () => void {
    const onceFn: InternalCallback = (...args: CallbackType<T, EventName>) => {
      this.off(event, onceFn)
      fn.apply(this, args)
    }
    onceFn._original = fn

    return this.on(event, onceFn)
  }

  /**
   * Register a before/after interceptor hook for a specific event or "*" (all events).
   */
  public addHook<EventName extends StringKeyOf<T> | "*">(
    event: EventName,
    handler: EventHookHandler<T, EventName>,
    phase: EventHookPhase = "before",
  ): () => void {
    if (!this.hooks[event]) {
      this.hooks[event] = []
    }

    const entry: HookEntry = {
      phase,
      handler: handler as (ctx: EventHookContext<any, any>) => void,
    }
    this.hooks[event].push(entry)

    return () => {
      const list = this.hooks[event]
      if (!list) return
      this.hooks[event] = list.filter((item) => item !== entry)
      if (this.hooks[event].length === 0) {
        delete this.hooks[event]
      }
    }
  }

  /**
   * Attach an external proxy module to this broker without modifying adapter source.
   */
  public registerProxy(proxy: EventProxy<T>): () => void {
    const teardown = proxy.setup(this)
    let disposed = false
    return () => {
      if (disposed) return
      disposed = true
      if (typeof teardown === "function") {
        teardown()
      }
    }
  }

  public listenerCount(event: StringKeyOf<T>): number {
    return this.callbacks[event]?.length ?? 0
  }

  public removeAllListeners(event?: StringKeyOf<T>): void {
    if (event !== undefined) {
      delete this.callbacks[event]
      delete this.hooks[event]
      return
    }
    this.callbacks = {}
    this.hooks = {}
  }

  private runHooks(
    event: StringKeyOf<T>,
    phase: EventHookPhase,
    ctx: EventHookContext<any, any>,
  ): void {
    const specificHooks = this.hooks[event] ?? []
    const wildcardHooks = this.hooks["*"] ?? []

    for (const entry of [...specificHooks, ...wildcardHooks]) {
      if (entry.phase !== phase) continue
      entry.handler(ctx)
      if (phase === "before" && ctx.cancelled) {
        return
      }
    }
  }
}

export function isRegExp(value: any): value is RegExp {
  return Object.prototype.toString.call(value) === '[object RegExp]'
}


/**
 * Check if object1 includes object2
 * @param object1 Object
 * @param object2 Object
 */
export function objectIncludes(
  object1: Record<string, any>,
  object2: Record<string, any>,
  options: { strict: boolean } = { strict: true },
): boolean {
  const keys = Object.keys(object2)

  if (!keys.length) {
    return true
  }

  return keys.every(key => {
    if (options.strict) {
      return object2[key] === object1[key]
    }

    if (isRegExp(object2[key])) {
      return object2[key].test(object1[key])
    }

    return object2[key] === object1[key]
  })
}

export type MaybeReturnType<T> = T extends (...args: any) => any ? ReturnType<T> : T

// oxlint-disable-next-lineno-unsafe-function-type
export function isFunction(value: any): value is Function {
  return typeof value === 'function'
}

/**
 * Optionally calls `value` as a function.
 * Otherwise it is returned directly.
 * @param value Function or any value.
 * @param context Optional context to bind to function.
 * @param props Optional props to pass to function.
 */
export function callOrReturn<T>(
  value: T,
  context: any = undefined,
  ...props: any[]
): MaybeReturnType<T> {
  if (isFunction(value)) {
    if (context) {
      return value.bind(context)(...props)
    }

    return value(...props)
  }

  return value as MaybeReturnType<T>
}

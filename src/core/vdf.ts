export interface Vdf { [key: string]: string | Vdf }

/** Parses Valve's text KeyValues format (libraryfolders.vdf, appmanifest_*.acf). */
export function parseVdf(text: string): Vdf {
  const tokens = text.matchAll(/"((?:\\.|[^"\\])*)"|([{}])|\/\/[^\n]*/g)
  const root: Vdf = {}
  const stack: Vdf[] = [root]
  let key: string | null = null
  for (const [, str, brace] of tokens) {
    const top = stack[stack.length - 1]!
    if (brace === '{') {
      if (key === null) continue
      const child: Vdf = {}
      top[key] = child
      stack.push(child)
      key = null
    } else if (brace === '}') {
      if (stack.length > 1) stack.pop()
      key = null
    } else if (str !== undefined) {
      const value = str.replace(/\\(.)/g, (_, c: string) => (c === 'n' ? '\n' : c === 't' ? '\t' : c))
      if (key === null) key = value
      else {
        top[key] = value
        key = null
      }
    }
  }
  return root
}

export const child = (v: Vdf | undefined, key: string): Vdf | undefined => {
  const hit = v && Object.keys(v).find((k) => k.toLowerCase() === key.toLowerCase())
  const value = hit ? v[hit] : undefined
  return typeof value === 'object' ? value : undefined
}

export const text = (v: Vdf | undefined, key: string): string | undefined => {
  const hit = v && Object.keys(v).find((k) => k.toLowerCase() === key.toLowerCase())
  const value = hit ? v[hit] : undefined
  return typeof value === 'string' ? value : undefined
}

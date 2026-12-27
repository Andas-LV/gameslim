import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { GameRecord } from '../shared/types'

interface Data { folders: string[]; records: Record<string, GameRecord>; lang: 'ru' | 'en' | null }

export class Store {
  data: Data = { folders: [], records: {}, lang: null }
  private writing: Promise<void> = Promise.resolve()

  constructor(private readonly file: string) {}

  async read() {
    try {
      this.data = { ...this.data, ...(JSON.parse(await readFile(this.file, 'utf8')) as Partial<Data>) }
    } catch {
      // First launch, or an unreadable file: start clean. Nothing here is irreplaceable.
    }
  }

  save(): Promise<void> {
    const json = JSON.stringify(this.data, null, 2)
    const write = async () => {
      await mkdir(dirname(this.file), { recursive: true })
      await writeFile(`${this.file}.tmp`, json)
      await rename(`${this.file}.tmp`, this.file)
    }
    return (this.writing = this.writing.then(write, write))
  }
}

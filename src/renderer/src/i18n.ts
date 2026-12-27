import { computed, ref } from 'vue'
import type { ErrorCode, ModeId } from '../../shared/types'

const ru = {
  search: 'Найти игру',
  all: 'Все', worth: 'Стоит сжать', compressed: 'Сжатые',
  sortSize: 'По размеру', sortSaving: 'По экономии', sortName: 'По названию',
  addFolder: 'Добавить папку', checkAll: 'Проверить все', loading: 'Ищу игры…',
  noGames: 'Игры не найдены', noGamesHint: 'Добавьте папку с игрой, чтобы проверить её.',
  noMatch: 'Под этот фильтр ничего не подходит.',
  notChecked: 'не проверена', checking: 'проверяю', working: 'в работе', queued: 'в очереди',
  packed: 'уже упакована', notSupported: 'диск не подходит', saves: (s: string) => `−${s}`, freedShort: (s: string) => `сжата, −${s}`,
  canFree: 'Можно освободить', alreadyFreed: 'Уже освобождено', checkedOf: (a: number, b: number) => `проверено ${a} из ${b}`,
  openFolder: 'Открыть папку', forget: 'Убрать из списка', recheck: 'Проверить заново',
  checkTitle: 'Сколько места вернёт эта игра?',
  checkText: 'Программа прочитает небольшие куски файлов и сожмёт их копии. Сама игра не изменится. Обычно это занимает до минуты.',
  check: 'Проверить игру',
  phaseScan: 'Считаю файлы', phaseSample: 'Читаю образцы', phaseMeasure: 'Сжимаю копии образцов',
  compressing: 'Сжимаю', restoring: 'Возвращаю как было', stopping: 'Заканчиваю начатые файлы…', stop: 'Остановить',
  freedSoFar: (s: string) => `освобождено ${s}`, takenSoFar: (s: string) => `занято обратно ${s}`,
  keepClosed: 'Не запускайте игру, пока идёт работа.',
  verdictGreat: (s: string) => `Стоит сжать: вернётся около ${s}`,
  verdictSome: (s: string) => `Выигрыш небольшой: около ${s}`,
  verdictNone: 'Сжимать нет смысла',
  verdictNoneText: 'Разработчик уже упаковал файлы, почти ничего не освободится.',
  verdictDone: (s: string) => `Игра сжата, освобождено ${s}`,
  verdictStopped: (s: string) => `Сжата частично, освобождено ${s}`,
  moreText: (s: string) => `В другом режиме можно вернуть ещё около ${s}.`,
  onDisk: 'на диске', willBe: 'станет', free: 'освободится', freed: 'освобождено', approx: 'Оценка по образцам файлов, результат может немного отличаться.',
  modeTitle: 'Режим сжатия',
  modes: {
    fast: ['Быстрый', 'Почти не нагружает процессор. Для сетевых игр и слабых ПК.'],
    balanced: ['Обычный', 'Подходит большинству игр.'],
    max: ['Сильный', 'Больше всего места, но загрузки чуть тяжелее для процессора.']
  } as Record<ModeId, [string, string]>,
  singleMode: 'Системное сжатие', singleModeText: 'Единственный режим, который есть в этой системе.',
  compress: 'Сжать игру', compressAnyway: 'Всё равно сжать', compressAgain: 'Сжать ещё раз', restore: 'Вернуть как было',
  updated: 'Игра обновилась после сжатия. Новые файлы снова обычные, их можно сжать ещё раз.',
  directStorage: 'Игра содержит DirectStorage. После сжатия загрузки могут замедлиться.',
  updating: 'Магазин ещё обновляет эту игру. Лучше дождаться конца обновления.',
  failed: (n: number) => `Не удалось обработать файлов: ${n}. Они остались без изменений.`,
  selected: (n: number) => `Выбрано: ${n}`, compressSelected: 'Сжать выбранные', clear: 'Сбросить', select: 'Выбрать',
  files: (n: string) => `Файлов: ${n}`,
  fsTitle: 'На этом диске сжатие недоступно',
  fsText: { win32: (fs: string) => `Нужна файловая система NTFS, а здесь ${fs}.`, darwin: (fs: string) => `Нужна файловая система APFS или HFS+, а здесь ${fs}.`, linux: (fs: string) => `Нужна файловая система Btrfs, а здесь ${fs}. Перенесите игру на раздел с Btrfs.` },
  toolTitle: 'Не хватает системной программы', toolText: 'Установите пакет btrfs-progs и проверьте игру ещё раз.',
  pick: 'Выберите игру слева', gb: 'ГБ', mb: 'МБ',
  errors: {
    busy: 'Дождитесь окончания текущей работы.', running: 'Игра запущена. Закройте её и попробуйте снова.',
    'not-found': 'Папка игры не найдена. Возможно, игру удалили или перенесли.', unsupported: 'На этом диске сжатие недоступно.',
    empty: 'В папке нет файлов.', 'protected-folder': 'Это системная или слишком общая папка. Выберите папку одной игры.',
    'no-space': 'На диске мало свободного места для этой операции.', cancelled: 'Проверка остановлена.', unknown: 'Что-то пошло не так.'
  } as Record<ErrorCode, string>
}

const en: typeof ru = {
  search: 'Find a game',
  all: 'All', worth: 'Worth it', compressed: 'Compressed',
  sortSize: 'By size', sortSaving: 'By savings', sortName: 'By name',
  addFolder: 'Add folder', checkAll: 'Check all', loading: 'Looking for games…',
  noGames: 'No games found', noGamesHint: 'Add a game folder to check it.',
  noMatch: 'Nothing matches this filter.',
  notChecked: 'not checked', checking: 'checking', working: 'working', queued: 'queued',
  packed: 'already packed', notSupported: 'disk not supported', saves: (s) => `−${s}`, freedShort: (s) => `compressed, −${s}`,
  canFree: 'Can be freed', alreadyFreed: 'Already freed', checkedOf: (a, b) => `${a} of ${b} checked`,
  openFolder: 'Open folder', forget: 'Remove from list', recheck: 'Check again',
  checkTitle: 'How much space can this game give back?',
  checkText: 'The app reads small pieces of the files and compresses copies of them. The game itself does not change. This usually takes under a minute.',
  check: 'Check game',
  phaseScan: 'Counting files', phaseSample: 'Reading samples', phaseMeasure: 'Compressing sample copies',
  compressing: 'Compressing', restoring: 'Restoring', stopping: 'Finishing files in progress…', stop: 'Stop',
  freedSoFar: (s) => `${s} freed`, takenSoFar: (s) => `${s} taken back`,
  keepClosed: 'Keep the game closed until this is done.',
  verdictGreat: (s) => `Worth it: gives back about ${s}`,
  verdictSome: (s) => `Small gain: about ${s}`,
  verdictNone: 'Not worth compressing',
  verdictNoneText: 'The developer already packed these files, so almost nothing would be freed.',
  verdictDone: (s) => `Compressed, ${s} freed`,
  verdictStopped: (s) => `Partly compressed, ${s} freed`,
  moreText: (s) => `Another mode could give back about ${s} more.`,
  onDisk: 'on disk', willBe: 'after', free: 'to be freed', freed: 'freed', approx: 'Estimated from file samples; the result may differ slightly.',
  modeTitle: 'Compression mode',
  modes: {
    fast: ['Light', 'Barely loads the processor. For online games and slower PCs.'],
    balanced: ['Standard', 'Suits most games.'],
    max: ['Strong', 'Frees the most space; loading works the processor a little harder.']
  },
  singleMode: 'System compression', singleModeText: 'The only mode this system offers.',
  compress: 'Compress game', compressAnyway: 'Compress anyway', compressAgain: 'Compress again', restore: 'Restore original',
  updated: 'The game was updated after compression. New files are uncompressed; you can compress again.',
  directStorage: 'This game includes DirectStorage. Loading may get slower after compression.',
  updating: 'The store is still updating this game. It is better to wait until that finishes.',
  failed: (n) => `Files that could not be processed: ${n}. They were left unchanged.`,
  selected: (n) => `Selected: ${n}`, compressSelected: 'Compress selected', clear: 'Clear', select: 'Select',
  files: (n) => `Files: ${n}`,
  fsTitle: 'Compression is not available on this disk',
  fsText: { win32: (fs) => `It needs NTFS, but this disk uses ${fs}.`, darwin: (fs) => `It needs APFS or HFS+, but this disk uses ${fs}.`, linux: (fs) => `It needs Btrfs, but this disk uses ${fs}. Move the game to a Btrfs partition.` },
  toolTitle: 'A system tool is missing', toolText: 'Install the btrfs-progs package and check the game again.',
  pick: 'Pick a game on the left', gb: 'GB', mb: 'MB',
  errors: {
    busy: 'Wait for the current work to finish.', running: 'The game is running. Close it and try again.',
    'not-found': 'The game folder was not found. It may have been moved or deleted.', unsupported: 'Compression is not available on this disk.',
    empty: 'The folder has no files.', 'protected-folder': 'This is a system folder or covers too much. Pick the folder of a single game.',
    'no-space': 'Not enough free disk space for this.', cancelled: 'Check stopped.', unknown: 'Something went wrong.'
  }
}

export const lang = ref<'ru' | 'en'>(navigator.language.toLowerCase().startsWith('ru') ? 'ru' : 'en')
export const t = computed(() => (lang.value === 'ru' ? ru : en))

export function size(bytes: number): string {
  const gb = Math.abs(bytes) / 2 ** 30
  const small = gb < 0.1
  const value = small ? gb * 1024 : gb
  const digits = small || value >= 100 ? 0 : 1
  return `${value.toLocaleString(lang.value, { minimumFractionDigits: digits, maximumFractionDigits: digits })} ${small ? t.value.mb : t.value.gb}`
}

<img src="public/logo.png" width="96" alt="">

# GameSlim

Показывает, сколько места на диске может вернуть игра, и сжимает её на месте. Игра продолжает запускаться как обычно: система распаковывает файлы при чтении.

*GameSlim shows how much disk space an installed game can give back, then compresses it in place using what the operating system already offers. Windows, macOS and Linux; interface in English and Russian. [Download](https://gameslim.pages.dev/en/).*

## Установка

Скачайте программу на сайте **[gameslim.pages.dev](https://gameslim.pages.dev)**. Все файлы есть и на странице [Releases](https://github.com/Andas-LV/gameslim-core/releases/latest).

- **Windows:** `GameSlim_…_x64-setup.exe`. Если появится синее окно SmartScreen, нажмите «Подробнее» → «Выполнить в любом случае».
- **macOS 12 и новее:** `GameSlim_…_universal.dmg`. Перетащите программу в «Программы» и попробуйте открыть. Когда система откажет, зайдите в «Системные настройки» → «Конфиденциальность и безопасность» и нажмите «Все равно открыть».
- **Linux:** `.deb` для Ubuntu, Debian и Mint, `.rpm` для Fedora, `.AppImage` для остальных. AppImage сначала разрешите запускать: `chmod +x GameSlim_*.AppImage`.

Если стоит версия 0.1, сначала удалите её: у 2.0 другой установщик. Список папок и результаты проверок перейдут сами, сжатые игры останутся сжатыми.

Предупреждения появляются потому, что у программы пока нет платной цифровой подписи. Весь код открыт, программы собирает GitHub Actions из этого репозитория.

Сжатие обратимо, но игру, которую нельзя скачать заново, сначала лучше скопировать.

## Как это работает

1. Программа сама находит игры Steam и Epic Games (Epic: Windows и macOS). Любую другую игру можно добавить папкой.
2. «Проверить» читает до 256 МБ образцов и сжимает их копии. Игра при этом не меняется.
3. «Сжать» обрабатывает файлы, «Вернуть как было» отменяет сжатие.

| ОС | Чем сжимает | Нужный диск | Режимы |
|---|---|---|---|
| Windows 10/11 | Сжатие CompactOS через Windows API (XPRESS8K, XPRESS16K, LZX) | NTFS | 3 |
| macOS | `ditto --hfsCompression` | APFS, HFS+ | 1 |
| Linux | `btrfs filesystem defragment -czstd` | Btrfs, пакет `btrfs-progs` | 1 |

После обновления игры изменённые файлы снова становятся обычными, программа об этом напомнит.
На Btrfs со снимками (snapshots) сжатие может занять дополнительное место: общие со снимком данные станут отдельной копией.

## Разработка

Программа написана на [Tauri 2](https://tauri.app): файлами занимается Rust, интерфейс на Vue. Нужны Node.js 22.12 или новее, Rust 1.92 или новее и [системные зависимости Tauri](https://tauri.app/start/prerequisites/) (на Windows это Visual Studio Build Tools с компонентом C++).

```
npm install
npm run dev      # запуск с горячей перезагрузкой
npm test         # тесты движка, сжимают настоящие временные файлы
npm run build    # установщик для текущей ОС
```

GitHub Actions собирает все три версии. Тег вида `v2.0.0` создаёт черновик релиза с файлами.

- `src`: интерфейс
- `src-tauri/engine`: поиск игр, оценка, сжатие; ничего не знает об окне
- `src-tauri/src`: окно, настройки и команды для интерфейса
- `tests/smoke.mjs`: открывает собранную программу и проходит путь пользователя

Переменная `GAMESLIM_DATA_DIR` переносит настройки в другую папку, удобно для проверок.

## Лицензия

[MIT](LICENSE)

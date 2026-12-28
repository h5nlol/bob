# Bob

A local AI assistant for Windows. It runs a model on your own PC, and it can use that PC: run commands, open apps, see the screen, move the mouse, type, read and write files, and search the web.

Two modes: **Chat** and **Code** (Code works inside a folder you pick).

## Install

You need 64-bit Windows 10 or 11 and about 6 GB of free disk space. A graphics card with 6 GB of memory or more is best.

1. Click **Code > Download ZIP** on this page and extract it somewhere permanent, such as `C:\Bob`.
2. Double-click **`setup.bat`**. It installs Electron and [llama.cpp](https://github.com/ggml-org/llama.cpp), the engine that runs the model (about 760 MB for NVIDIA cards, 40 MB for others). If it stops halfway, run it again and it continues.
3. Download a model and put it in the `models` folder. Bob was built with [Huihui-Qwen3.5-4B-abliterated](https://huggingface.co/mradermacher/Huihui-Qwen3.5-4B-abliterated-GGUF/tree/main). Get two files:
   - `Huihui-Qwen3.5-4B-abliterated.Q4_K_M.gguf` (2.7 GB), the model
   - `Huihui-Qwen3.5-4B-abliterated.mmproj-Q8_0.gguf` (0.4 GB), which lets Bob see screenshots and images
4. Open **Bob** from the Desktop shortcut. The model is ready when the dot at the bottom left turns green.

Closing the window stops the model and frees the memory.

## If something is wrong

- **Slow, or the model fails to load:** open Settings, lower the context size first, then the GPU slider, and click *Apply & restart model*.
- **NVIDIA card, model fails to load:** update your graphics driver. If that doesn't help, delete the `bin` folder, open a terminal in the Bob folder and run `.\setup.bat -Backend vulkan`.
- **Different model:** put any `.gguf` file in `models/` and remove the old one. For screenshots and images, add the model's matching `mmproj` file too.
- **No good graphics card:** use an online model instead. In Settings pick OpenRouter, OpenAI, Anthropic or Custom and paste your own API key. Keys are stored encrypted on your PC.

## Safety: read this

- The model linked above is *abliterated*, meaning its refusals were removed. It is also small, so it makes mistakes and can say false things confidently.
- Bob asks before running commands, writing files, clicking or typing. Read each request before you allow it. **Leave auto-approve off.**
- Commands that delete or wipe files are blocked, even if you approve them. This is a filter on known commands, not a guarantee: Bob can still overwrite a file, or click a delete button. Keep backups of anything important.
- With an online model, your messages and screenshots go to that provider.

## Extras

- **Memory:** tell Bob to remember something, or edit it in Settings. Chats, memory and settings live in `data/`.
- **Skills:** add folders with a `SKILL.md` to `skills/`. See `skills/README.txt`.
- **Antigravity CLI:** if `agy` is installed, Bob can hire its agents. They run with full permissions and are **not** covered by the delete block.

## Development

- `npm start` runs the app.
- `node guardtest.js` checks the delete block.
- `npm run selftest -- --provider local` runs the scenarios in `selftest.json` against the model. They run real commands and open real apps.

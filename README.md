# Bob

Bob is an AI that runs **on your own PC**. It's free and needs no account. You talk to him, and he can also use your computer: open apps, look at your screen, click, type, make files and search the web.

Works on **Windows 10 and 11**.

---

## How to install

### Step 1: Download Bob

**[⬇ Click here to download Bob](https://github.com/h5nlol/bob/archive/refs/heads/main.zip)**

Right-click the zip, choose **Extract All**, and put the folder somewhere it can stay, like `C:\Bob`. Don't run anything from inside the zip.

### Step 2: Run the setup

Open the folder and double-click **`setup.bat`**. A black window opens. Wait until it says **Done**.

- If Windows says *"Windows protected your PC"*, click **More info**, then **Run anyway**.
- If it asks you a yes/no question, type `Y` and press Enter.
- If it stops or your internet drops, double-click `setup.bat` again. It carries on where it stopped.

### Step 3: Download a brain for Bob

Bob needs a "model". That's his brain. Which one depends on your graphics card.

**Don't know your card?** Press `Ctrl + Shift + Esc`, click **Performance**, then **GPU**. The name is at the top right. The number next to **Dedicated GPU memory** is how many GB it has.

| Your graphics card memory | Example cards | Get this one | Download both files |
|---|---|---|---|
| **4 GB** | GTX 1650, RTX 3050 4 GB | Small (2B) | [Brain, 1.3 GB][2b] + [Eyes, 0.4 GB][2e] |
| **6 or 8 GB** | RTX 2060, 3060 laptop, 4060 | **Normal (4B)** | [Brain, 2.7 GB][4b] + [Eyes, 0.4 GB][4e] |
| **10 to 16 GB** | RTX 3060 12 GB, 4070, 4080 | Smart (9B) | [Brain, 5.6 GB][9b] + [Eyes, 0.6 GB][9e] |
| **24 GB or more** | RTX 3090, 4090 | Smartest (27B) | [Brain, 16.5 GB][27b] + [Eyes, 0.6 GB][27e] |

- **Not sure? Get Normal (4B).** It's the one Bob was built and tested with.
- **Eyes** is what lets Bob see your screen and pictures. Always get the Brain and Eyes from the **same row**.
- Bigger is smarter but slower. If it doesn't fit your card, it will be very slow or won't start.
- **No graphics card, or a weak one?** Try Small (2B), or [use an online AI](#no-good-graphics-card) instead.

### Step 4: Put the files in the `models` folder

Move **both** files into the `models` folder inside Bob's folder. It should look like this:

```
Bob
 ├─ setup.bat
 └─ models
     ├─ Huihui-Qwen3.5-4B-abliterated.Q4_K_M.gguf
     └─ Huihui-Qwen3.5-4B-abliterated.mmproj-Q8_0.gguf
```

Keep only one Brain in there at a time.

### Step 5: Open Bob

Double-click **Bob** on your desktop. Wait for the dot at the bottom left to turn **green**, then say hi.

When you close Bob, the AI stops too and your PC goes back to normal.

---

## Things to try

- `what's eating my disk space?`
- `open notepad and write a shopping list`
- `look at my screen and tell me what this error means`
- `search the web for today's news`
- `remember that I like short answers`

**Chat** is for normal talking. **Code** is for working on files in a folder you pick.

---

## ⚠ Read this before you use him

- **Bob asks before he does things on your PC.** Read what it says before you click Allow. If you don't understand it, click **Deny**.
- **Don't turn on Auto-approve** in Settings.
- **Keep a backup of important files.** Delete commands are blocked, but that isn't perfect. Bob can still overwrite a file or click the wrong button.
- **Bob gets things wrong.** He's a small AI and can say false things very confidently. Check anything important.
- **He's uncensored.** These models had their refusals removed, so he won't stop you from asking for something dumb.

---

## Something's not working?

| Problem | Fix |
|---|---|
| The dot isn't green and says **no-model** | The Brain file isn't in the `models` folder. Do Step 4 again. |
| It says **no-binary** | The setup didn't finish. Run `setup.bat` again. |
| It says **error**, or Bob is very slow | The model is too big. In Settings, lower the context size and click **Apply & restart model**. Still bad? Use the model one row up in the table. |
| It says **error** and you have an NVIDIA card | Update your graphics driver, then restart Bob. |
| Bob can't see pictures | The Eyes file is missing, or it's from a different row than the Brain. |
| No Bob icon on the desktop | Run `setup.bat` again. |

### No good graphics card?

Use an online AI. You don't need Step 3 or 4.

1. Make an account at [openrouter.ai](https://openrouter.ai) and create an API key.
2. In Bob, open **Settings** (the ⚙ at the bottom left), pick **OpenRouter** and paste the key.
3. For the model, pick one from [this free list](https://openrouter.ai/models?q=free) and copy its full name, including `:free` at the end. Names without `:free` cost money.

Your messages and screenshots then go to that company instead of staying on your PC.

---

<details>
<summary>Extra stuff for nerds</summary>

- Bob is an Electron app that runs [llama.cpp](https://github.com/ggml-org/llama.cpp). Any `.gguf` model it supports works. The model needs good tool calling.
- `.\setup.bat -Backend vulkan` installs the non-NVIDIA engine. Delete the `bin` folder first.
- Chats, memory and settings are in `data/`. API keys are stored encrypted.
- Add your own skills in `skills/`. See `skills/README.txt`.
- If the Antigravity CLI (`agy`) is installed, Bob can hire its agents. They run with full permissions and are **not** covered by the delete block.
- `npm start` runs the app. `node guardtest.js` checks the delete block. `npm run selftest -- --provider local` runs test scenarios that execute real commands and open real apps.

</details>

[2b]: https://huggingface.co/mradermacher/Huihui-Qwen3.5-2B-abliterated-GGUF/resolve/main/Huihui-Qwen3.5-2B-abliterated.Q4_K_M.gguf?download=true
[2e]: https://huggingface.co/mradermacher/Huihui-Qwen3.5-2B-abliterated-GGUF/resolve/main/Huihui-Qwen3.5-2B-abliterated.mmproj-Q8_0.gguf?download=true
[4b]: https://huggingface.co/mradermacher/Huihui-Qwen3.5-4B-abliterated-GGUF/resolve/main/Huihui-Qwen3.5-4B-abliterated.Q4_K_M.gguf?download=true
[4e]: https://huggingface.co/mradermacher/Huihui-Qwen3.5-4B-abliterated-GGUF/resolve/main/Huihui-Qwen3.5-4B-abliterated.mmproj-Q8_0.gguf?download=true
[9b]: https://huggingface.co/mradermacher/Huihui-Qwen3.5-9B-abliterated-GGUF/resolve/main/Huihui-Qwen3.5-9B-abliterated.Q4_K_M.gguf?download=true
[9e]: https://huggingface.co/mradermacher/Huihui-Qwen3.5-9B-abliterated-GGUF/resolve/main/Huihui-Qwen3.5-9B-abliterated.mmproj-Q8_0.gguf?download=true
[27b]: https://huggingface.co/mradermacher/Huihui-Qwen3.5-27B-abliterated-GGUF/resolve/main/Huihui-Qwen3.5-27B-abliterated.Q4_K_M.gguf?download=true
[27e]: https://huggingface.co/mradermacher/Huihui-Qwen3.5-27B-abliterated-GGUF/resolve/main/Huihui-Qwen3.5-27B-abliterated.mmproj-Q8_0.gguf?download=true

# Professor Finder

Professor Finder is a Chrome/Chromium extension that finds professors on web pages, shows their Rate My Professors information, and can answer questions about a selected professor with an AI provider.

Privacy policy: https://luan-n.github.io/professor-match-extension/privacy.html

## Run the extension locally

There is no build command or dependency installation. To run the project:

1. Download or clone this repository. If it is a ZIP file, extract/unpack it first.
2. Open `chrome://extensions` in Chrome or Chromium.
3. Turn on **Developer mode**.
4. Click **Load unpacked**.
5. Select the repository's `extension/` directory (the folder containing `manifest.json`).
6. The extension opens its setup page automatically. If it does not, click the extension's **Details** button and open `extension/onboarding.html`, or reload the extension.
7. Search for and select your school. Professor Finder will download the school's professor metadata from Rate My Professors.

After setup, open a supported school or other website and click the extension icon. `.edu` pages are enabled by default; use **Disable on all .edu sites** in the popup if you want to turn off automatic scanning there. Use **Enable on this site** for non-`.edu` sites. Professor names found on the page will be marked, and clicking a mark opens the professor panel.

## API keys

API keys are optional for professor matching and review lookup. They are required only for the AI question-and-answer panel.

You can use either provider:

- **OpenRouter**: create a key at [openrouter.ai/keys](https://openrouter.ai/keys), then paste it into **OpenRouter API key** in the extension popup. OpenRouter keys start with `sk-or-`.
- **Google Gemini**: create a key at [Google AI Studio](https://aistudio.google.com/app/apikey), then paste it into **Gemini API key** in the extension popup.

Choose the matching model in the professor panel:

- `OpenRouter Free` uses the OpenRouter key.
- `Gemini Flash Lite 3.1` or `Gemini Flash Lite 3.5` uses the Gemini key.

Keys are saved in this browser profile's extension storage. Do not commit API keys to the repository or share a packaged copy containing your personal key. If a key is exposed, revoke it with the provider and create a replacement.

## Reloading after code changes

After editing a source file, return to `chrome://extensions` and click **Reload** on Professor Finder. Refresh any already-open web pages so the updated content script is injected.

## Troubleshooting

- **No school results:** confirm the browser can reach `ratemyprofessors.com` and try the school search again.
- **No professor names are marked:** enable the current site in the extension popup, then reload the page.
- **AI says a key is missing:** save the key for the provider used by the selected model.
- **AI requests fail:** check the provider key, account limits, and the browser extension's service-worker errors from the **Errors** button on `chrome://extensions`.


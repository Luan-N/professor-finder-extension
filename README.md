# Professor Finder

Professor Finder is a Chrome/Chromium extension that finds professors on web pages, shows their Rate My Professors information, and can answer questions about a selected professor with an AI provider.

Privacy policy: https://luan-n.github.io/professor-finder-extension/privacy.html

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

During setup, Professor Finder explains its page scanning and AI data handling and asks for consent before searching for a school or loading professor data. If you use the AI assistant, page text and conversation context are sent to the backend; relevant context is sent to Kilo to generate the response. See the [privacy policy](https://luan-n.github.io/professor-finder-extension/privacy.html).

## AI assistant

The AI question-and-answer panel sends its requests to the Professor Finder backend, which uses Kilo's `kilo-auto/small` route. Users do not need to provide an API key. Kilo may route requests to different model providers, and model availability or response time can vary.

The deployed API is at `https://api.professorfinder.app`. Its health check is `https://api.professorfinder.app/health`.

For course-specific comparisons, the backend sends a course filter to Rate My Professors and fetches up to 30 matching reviews per professor. Reviews for multiple professors are fetched concurrently. The assistant activity panel shows the steps taken, elapsed time, and token usage when available.

For SJSU Computer Science syllabus questions and professor comparisons, the backend looks up the latest posted term's official list, filters by course and/or instructor surnames, and extracts text from matching syllabus PDFs. The extracted syllabus text is sent to Kilo with the question; answers can include the official PDF source link.

## Reloading after code changes

After editing a source file, return to `chrome://extensions` and click **Reload** on Professor Finder. Refresh any already-open web pages so the updated content script is injected.

## Troubleshooting

- **No school results:** confirm the browser can reach `ratemyprofessors.com` and try the school search again.
- **No professor names are marked:** enable the current site in the extension popup, then reload the page.
- **AI requests fail:** check `https://api.professorfinder.app/health`, then inspect the browser extension's service-worker errors from the **Errors** button on `chrome://extensions`.


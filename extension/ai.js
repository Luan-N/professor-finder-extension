// The content script never calls OpenRouter directly.
// It asks the background service worker to run the AI agent.
async function runAIAgent(professor, userQuestion, history = [], courseContext = "", forceComparison = false) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(
      { action: "RUN_AI_AGENT", professor, userQuestion, history, courseContext, forceComparison },
      (response) => {
        if (chrome.runtime.lastError) {
          resolve(`Error: ${chrome.runtime.lastError.message}`);
        } else if (!response?.success) {
          resolve(`Error: ${response?.error || "AI request failed."}`);
        } else {
          resolve(response.answer || "The AI returned an empty answer.");
        }
      }
    );
  });
}


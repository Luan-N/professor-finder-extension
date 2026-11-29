// The content script never calls OpenRouter directly.
// It asks the background service worker to run the AI agent.
async function runAIAgent(professor, userQuestion, history = [], courseContext = "") {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(
      { action: "RUN_AI_AGENT", professor, userQuestion, history, courseContext },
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

// The comparison button uses a dedicated path so it does not depend on the
// model deciding whether it should call the comparison tool.
async function runProfessorComparison(professor, courseContext = "") {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(
      { action: "RUN_COMPARISON", professor, courseContext },
      (response) => {
        if (chrome.runtime.lastError) {
          resolve(`Error: ${chrome.runtime.lastError.message}`);
        } else if (!response?.success) {
          resolve(`Error: ${response?.error || "Comparison failed."}`);
        } else {
          resolve(response.answer || "The comparison returned an empty answer.");
        }
      }
    );
  });
}

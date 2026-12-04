function getCurrentPageContext() {
  try {
    const pageClone = document.body?.cloneNode(true);
    if (!pageClone) return { title: document.title, url: window.location.href, text: "" };

    pageClone.querySelectorAll("#professor-match-ai-sidebar, .professor-popover, script, style, noscript")
      .forEach((element) => element.remove());

    return {
      title: document.title,
      url: window.location.href,
      text: (pageClone.innerText || pageClone.textContent || "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 24000)
    };
  } catch (error) {
    return { title: document.title || "", url: window.location.href, text: "" };
  }
}

async function runAIAgent(professor, userQuestion, comparisonProfessors = [], conversationContext = {}) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(
      {
        action: "RUN_AI_AGENT",
        professor,
        userQuestion,
        comparisonProfessors,
        pageContext: getCurrentPageContext(),
        conversationContext
      },
      (response) => {
        if (chrome.runtime.lastError) {
          resolve(`Error: ${chrome.runtime.lastError.message}`);
        } else if (!response?.success) {
          resolve(`Error: ${response?.error || "AI request failed."}`);
        } else {
          resolve({
            answer: response.answer || "The AI returned an empty answer.",
            usage: response.usage || null,
            elapsedMs: response.elapsedMs || null
          });
        }
      }
    );
  });
}

// Receive progress events from the worker and turn them into an accumulating
// activity log instead of replacing the status with one generic message.
chrome.runtime.onMessage.addListener((request) => {
  if (request.action !== "AI_PROGRESS" || typeof request.message !== "string") return;

  const progressMessage = document.querySelector(
    "#professor-match-ai-sidebar .professor-ai-progress-message"
  );

  const activeSteps = professorMatchState.conversation.activeAuditSteps;
  if (Array.isArray(activeSteps)) activeSteps.push(request.message);

  if (!progressMessage) return;

  const currentText = progressMessage.querySelector(".professor-ai-progress-current-text");
  const steps = progressMessage.querySelector(".professor-ai-progress-steps");
  if (!currentText || !steps || currentText.textContent === request.message) return;

  const completedStep = document.createElement("div");
  completedStep.className = "professor-ai-progress-step";
  completedStep.textContent = currentText.textContent;
  steps.appendChild(completedStep);
  currentText.textContent = request.message;
  steps.scrollTop = steps.scrollHeight;
});

const isTopFrame = window.top === window;

// Shared state for the primary professor, optional comparison context, and the
// one open sidebar conversation. Messages are persisted by primary professor ID.
const professorMatchState = {
  selectedProfessor: null,
  comparisonProfessors: [],
  conversation: {
    professorId: null,
    messages: [],
    auditTrail: [],
    activeAuditSteps: []
  }
};

window.professorMatchState = professorMatchState;

// Create the popover button that opens the single reusable AI sidebar.
function createSidebarTrigger(professor) {
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "professor-ai-sidebar-trigger";
  trigger.setAttribute("aria-label", "Open AI assistant");
  trigger.title = "Open AI assistant";
  trigger.textContent = "✨ Open AI Assistant";
  trigger.addEventListener("click", () => {
    openAISidebar(professor);
  });
  return trigger;
}

// Keep the current professor available to sidebar consumers without creating a
// separate sidebar instance for every professor.
function setCurrentProfessorContext(professor) {
  professorMatchState.selectedProfessor = { ...professor };
  updateSidebarContextLabels(professor);
}

// Build the human-readable context name shown beside the composer.
function getContextLabel(primaryProfessor) {
  const names = [
    primaryProfessor,
    ...professorMatchState.comparisonProfessors
  ]
    .map((entry) => `${entry.firstName || ""} ${entry.lastName || ""}`.trim())
    .filter(Boolean);

  return names.join(" | ") || "this professor";
}

// Update the visible composer context when a comparison professor is selected
// while the sidebar is already open.
function updateSidebarContextLabels(primaryProfessor) {
  const sidebar = document.querySelector("#professor-match-ai-sidebar");
  if (!sidebar) return;

  const contextLabel = `Ask about ${getContextLabel(primaryProfessor)}`;
  const label = sidebar.querySelector(".professor-ai-sidebar-composer-label");
  const input = sidebar.querySelector(".professor-ai-sidebar-input");
  if (label) label.textContent = contextLabel;
  if (input) input.placeholder = `${contextLabel}...`;
}

// Store secondary professor context without changing the primary professor or
// the conversation storage key.
function setComparisonContext(primaryProfessor, comparisonProfessor) {
  if (String(primaryProfessor?.id || "") !== String(professorMatchState.conversation.professorId || "")) {
    professorMatchState.comparisonProfessors = [];
  }

  professorMatchState.comparisonProfessors = comparisonProfessor ? [{ ...comparisonProfessor }] : [];
  setCurrentProfessorContext(primaryProfessor);
}

// A newly opened primary professor starts with no secondary comparison context.
function clearComparisonContext() {
  professorMatchState.comparisonProfessors = [];
  professorMatchState.selectedProfessor = null;
}

// Close the assistant when its primary professor popover is removed. The
// conversation remains saved, but the live professor context is cleared.
function handlePrimaryPopoverRemoved() {
  document.querySelector("#professor-match-ai-sidebar")?.remove();
  clearComparisonContext();
}

// Render a saved or completed message as plain text. This intentionally avoids
// interpreting model output as HTML or Markdown.
function removeMarkdownFormatting(value) {
  return String(value || "")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+[.)]\s+/gm, "")
    .replace(/\*\*(.*?)\*\*/gs, "$1")
    .replace(/__(.*?)__/gs, "$1")
    .replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, "$1")
    .replace(/(?<!_)_([^_\n]+)_(?!_)/g, "$1")
    .replace(/`{1,3}([^`\n]+)`{1,3}/g, "$1");
}

function appendConversationMessage(container, role, content) {
  const message = document.createElement("div");
  message.className = `professor-ai-message professor-ai-message-${role}`;
  message.textContent = role === "assistant" ? removeMarkdownFormatting(content) : content;
  container.appendChild(message);
  container.scrollTop = container.scrollHeight;
  return message;
}

// Keep tool activity available for inspection without mixing it into the
// persisted conversation messages.
function appendAuditDetails(container, steps, usage = null, elapsedMs = null) {
  if ((!Array.isArray(steps) || steps.length === 0) && !usage && !elapsedMs) return;

  const details = document.createElement("details");
  details.className = "professor-ai-audit";

  const summary = document.createElement("summary");
  summary.textContent = "View activity";
  details.appendChild(summary);

  const list = document.createElement("div");
  list.className = "professor-ai-audit-list";
  for (const step of steps) {
    const item = document.createElement("div");
    item.textContent = step;
    list.appendChild(item);
  }

  if (elapsedMs) {
    const timeItem = document.createElement("div");
    timeItem.textContent = `Time taken: ${(elapsedMs / 1000).toFixed(1)} seconds`;
    list.appendChild(timeItem);
  }

  if (usage) {
    const usageItem = document.createElement("div");
    usageItem.textContent = `Token usage: ${usage.totalTokens.toLocaleString()} total (${usage.promptTokens.toLocaleString()} prompt, ${usage.completionTokens.toLocaleString()} response)`;
    list.appendChild(usageItem);
  }

  details.appendChild(list);
  container.appendChild(details);
}

// Render the temporary assistant activity card with a spinner and completed
// steps. It is replaced by the final answer when the request finishes.
function appendProgressMessage(container, initialStatus) {
  const message = document.createElement("div");
  message.className = "professor-ai-message professor-ai-message-assistant professor-ai-progress-message";

  const current = document.createElement("div");
  current.className = "professor-ai-progress-current";

  const spinner = document.createElement("span");
  spinner.className = "professor-ai-progress-spinner";
  spinner.setAttribute("aria-hidden", "true");

  const currentText = document.createElement("span");
  currentText.className = "professor-ai-progress-current-text";
  currentText.textContent = initialStatus;
  current.append(spinner, currentText);

  const steps = document.createElement("div");
  steps.className = "professor-ai-progress-steps";

  message.append(current, steps);
  container.appendChild(message);
  container.scrollTop = container.scrollHeight;
  return message;
}

// Keep each professor's short-term conversation separate in local extension
// storage so switching professors cannot mix their context.
function getConversationStorageKey(professorId) {
  return `aiConversation_${professorId}`;
}

// Load and validate the saved messages for one professor.
async function loadConversation(professorId) {
  if (!professorId) return [];

  const key = getConversationStorageKey(professorId);
  const stored = await chrome.storage.local.get(key);
  const conversation = stored[key];
  return Array.isArray(conversation?.messages)
    ? conversation.messages.filter((message) =>
      (message?.role === "user" || message?.role === "assistant") &&
      typeof message.content === "string"
    )
    : [];
}

// Persist only the professor ID and role-tagged messages needed to restore the
// sidebar conversation later.
async function saveConversation() {
  const { professorId, messages } = professorMatchState.conversation;
  if (!professorId) return;

  try {
    await chrome.storage.local.set({
      [getConversationStorageKey(professorId)]: {
        professorId,
        messages
      }
    });
  } catch (error) {
    console.warn("Could not save AI conversation:", error.message);
  }
}

// Open or rebuild the single sidebar, load the matching professor conversation,
// and wire the composer, templates, keyboard shortcut, and AI request flow.
async function openAISidebar(professor) {
  if (!isTopFrame) return;

  setCurrentProfessorContext(professor);

  const professorId = String(professor.id || "");
  const isNewConversation = professorMatchState.conversation.professorId !== professorId;
  if (isNewConversation) {
    professorMatchState.conversation = {
      professorId,
      messages: [],
      auditTrail: [],
      activeAuditSteps: []
    };

    try {
      professorMatchState.conversation.messages = await loadConversation(professorId);
    } catch (error) {
      console.warn("Could not load saved AI conversation:", error.message);
    }

    if (professorMatchState.conversation.professorId !== professorId) return;
  }

  let sidebar = document.querySelector(".professor-ai-sidebar");
  const shouldCreateSidebar = !sidebar;
  if (!sidebar) {
    sidebar = document.createElement("aside");
    sidebar.id = "professor-match-ai-sidebar";
    sidebar.className = "professor-ai-sidebar";
    sidebar.setAttribute("aria-label", "AI assistant sidebar");
    document.body.appendChild(sidebar);
  }

  if (!shouldCreateSidebar && !isNewConversation) return;

  sidebar.replaceChildren();

  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.className = "professor-ai-sidebar-close";
  closeButton.setAttribute("aria-label", "Close AI assistant");
  closeButton.textContent = "×";
  closeButton.addEventListener("click", () => {
    sidebar.remove();
  });

  const newConversationButton = document.createElement("button");
  newConversationButton.type = "button";
  newConversationButton.className = "professor-ai-sidebar-new";
  newConversationButton.setAttribute("aria-label", "Start a new conversation");
  newConversationButton.title = "New conversation";
  newConversationButton.textContent = "+";
  newConversationButton.addEventListener("click", async (event) => {
    event.stopPropagation();

    // Clear both in-memory messages and the saved conversation for this
    // primary professor, while keeping the current professor context.
    professorMatchState.conversation.messages = [];
    professorMatchState.conversation.auditTrail = [];
    professorMatchState.conversation.activeAuditSteps = [];
    try {
      await chrome.storage.local.remove(getConversationStorageKey(professorId));
    } catch (error) {
      console.warn("Could not clear saved AI conversation:", error.message);
    }
    sidebar.remove();
    await openAISidebar(professor);
  });

  const header = document.createElement("div");
  header.className = "professor-ai-sidebar-header";

  const title = document.createElement("h2");
  title.className = "professor-ai-sidebar-title";
  title.textContent = "Professor assistant";

  header.append(title, newConversationButton, closeButton);

  const body = document.createElement("div");
  body.className = "professor-ai-sidebar-body";

  for (const message of professorMatchState.conversation.messages) {
    const audit = message.role === "assistant"
      ? professorMatchState.conversation.auditTrail.find((entry) => entry.answer === message.content)
      : null;
    const renderedMessage = appendConversationMessage(body, message.role, message.content);
    if (audit) appendAuditDetails(renderedMessage, audit.steps, audit.usage, audit.elapsedMs);
  }

  const composer = document.createElement("div");
  composer.className = "professor-ai-sidebar-composer";

  const contextLabel = `Ask about ${getContextLabel(professor)}`;
  const composerLabel = document.createElement("div");
  composerLabel.className = "professor-ai-sidebar-composer-label";
  composerLabel.textContent = contextLabel;
  const input = document.createElement("textarea");
  input.className = "professor-ai-sidebar-input";
  input.rows = 1;
  input.placeholder = `${contextLabel}...`;

  let blankState = null;
  if (professorMatchState.conversation.messages.length === 0) {
    blankState = document.createElement("div");
    blankState.className = "professor-ai-blank-state";

    const blankStateTitle = document.createElement("h3");
    blankStateTitle.textContent = "Try asking";
    blankState.appendChild(blankStateTitle);

    const selectedName = `${professor.firstName || ""} ${professor.lastName || ""}`.trim() || "this professor";
    const courseCodes = Array.isArray(professor.courses) ? professor.courses : [];
    const course = String(courseCodes[0] || "").replace(/^([A-Z]+)(\d)/i, "$1 $2");
    const syllabusCourseCode = courseCodes.find((code) => /^CS\s*\d/i.test(String(code)));
    const syllabusCourse = String(syllabusCourseCode || "").replace(/^([A-Z]+)(\d)/i, "$1 $2");
    const rating = Number.isFinite(Number(professor.avgRating)) ? Number(professor.avgRating).toFixed(1) : null;
    const difficulty = Number.isFinite(Number(professor.avgDifficulty)) ? Number(professor.avgDifficulty).toFixed(1) : null;
    let schoolName = "";
    try {
      ({ schoolName = "" } = await chrome.storage.local.get("schoolName"));
    } catch (error) {
      console.warn("Could not load the selected school for syllabus suggestions:", error.message);
    }
    const prompts = [
      rating && difficulty
        ? `How should I interpret ${selectedName}'s ${rating} rating and ${difficulty} difficulty?`
        : `What do students think of ${selectedName}?`,
      `What do reviews say about ${selectedName}'s teaching and grading?`,
      course
        ? `What do reviews say about ${selectedName} in ${course}?`
        : `What do reviews say about ${selectedName}'s workload and exams?`
    ];
    if (/san jose state/i.test(schoolName) && syllabusCourse) {
      prompts.push(`What do the latest ${syllabusCourse} syllabi say about course policies and grading?`);
      prompts.push(`What CS syllabi are listed for ${selectedName} in the latest SJSU term?`);
    }

    for (const prompt of prompts) {
      const promptButton = document.createElement("button");
      promptButton.type = "button";
      promptButton.className = "professor-ai-prompt";
      promptButton.textContent = prompt;
      promptButton.addEventListener("click", (event) => {
        event.stopPropagation();
        input.value = prompt;
        askAI();
      });
      blankState.appendChild(promptButton);
    }

    body.appendChild(blankState);
  }

  const askButton = document.createElement("button");
  askButton.type = "button";
  askButton.className = "professor-ai-sidebar-ask";
  askButton.setAttribute("aria-label", "Send question");
  askButton.textContent = "➤";

  const composerFooter = document.createElement("div");
  composerFooter.className = "professor-ai-sidebar-composer-footer";

  composerFooter.append(askButton);

  const askAI = async () => {
    const question = input.value.trim();
    if (!question) return;

    blankState?.remove();
    professorMatchState.conversation.messages.push({ role: "user", content: question });
    appendConversationMessage(body, "user", question);
    input.value = "";
    await saveConversation();

    askButton.disabled = true;
    askButton.classList.add("is-loading");
    askButton.textContent = "";
    const professorName = `${professor.firstName || ""} ${professor.lastName || ""}`.trim() || "the selected professor";
    const initialStatus = `Preparing context for ${professorName}...`;
    const answerMessage = appendProgressMessage(body, initialStatus);
    professorMatchState.conversation.activeAuditSteps = [];

    try {
      const result = await runAIAgent(
        professor,
        question,
        professorMatchState.comparisonProfessors,
        {
          messages: professorMatchState.conversation.messages.slice(0, -1),
          auditTrail: professorMatchState.conversation.auditTrail.slice(-5)
        }
      );
      const answer = removeMarkdownFormatting(typeof result === "string" ? result : result.answer);
      const usage = typeof result === "string" ? null : result.usage;
      const elapsedMs = typeof result === "string" ? null : result.elapsedMs;
      const auditSteps = [...professorMatchState.conversation.activeAuditSteps];
      answerMessage.classList.remove("professor-ai-progress-message");
      answerMessage.textContent = answer;
      appendAuditDetails(answerMessage, auditSteps, usage, elapsedMs);
      professorMatchState.conversation.messages.push({ role: "assistant", content: answer });
      professorMatchState.conversation.auditTrail.push({ question, answer, steps: auditSteps, usage, elapsedMs });
      professorMatchState.conversation.activeAuditSteps = [];
      await saveConversation();
    } catch (error) {
      const errorMessage = `Error: ${error.message}`;
      const auditSteps = [...professorMatchState.conversation.activeAuditSteps];
      answerMessage.classList.remove("professor-ai-progress-message");
      answerMessage.textContent = errorMessage;
      appendAuditDetails(answerMessage, auditSteps);
      professorMatchState.conversation.messages.push({ role: "assistant", content: errorMessage });
      professorMatchState.conversation.auditTrail.push({ question, answer: errorMessage, steps: auditSteps });
      professorMatchState.conversation.activeAuditSteps = [];
      await saveConversation();
    } finally {
      askButton.disabled = false;
      askButton.classList.remove("is-loading");
      askButton.textContent = "➤";
    }
  };

  askButton.addEventListener("click", askAI);
  input.addEventListener("keydown", (event) => {
    if (event.isComposing) return;

    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      askAI();
    }
  });
  const composerBox = document.createElement("div");
  composerBox.className = "professor-ai-sidebar-composer-box";
  composerBox.append(input, composerFooter);
  composer.append(composerLabel, composerBox);
  sidebar.append(header, body, composer);
  input.focus();
}

window.professorSidebar = {
  setContext: setCurrentProfessorContext,
  setComparisonContext,
  clearComparisonContext,
  handlePrimaryPopoverRemoved,
  open: openAISidebar,
  createTrigger: createSidebarTrigger
};

// Keep track of all professors found on the current page
let pageProfessors = []; 
let activeComparisonResponse = null;

chrome.runtime.onMessage.addListener((request) => {
  if (request.action !== "COMPARISON_PROGRESS" || !activeComparisonResponse?.isConnected) {
    return;
  }

  if (request.fromCache) {
    activeComparisonResponse.textContent = "🤖 Using saved comparison data...";
    return;
  }

  activeComparisonResponse.textContent =
    `🤖 Checking professors ${request.current} of ${request.total}...`;
});

// Content script: scans web pages for professor names from saved storage and marks them
console.log("Professor Match content.js started");
const MARKER_CLASS = "professor-match-marker";

async function isAllowedSite() {
  const hostname = window.location.hostname.toLowerCase();
  if (hostname.endsWith(".edu")) return true;
  
  const { allowedDomains = [] } = await chrome.storage.local.get("allowedDomains");
  return allowedDomains.some(domain => 
    hostname === domain || hostname.endsWith("." + domain)
  );
}

async function getSavedProfessors() {
  const result = await chrome.storage.local.get("professors");
  return result.professors || [];
}

function buildProfessorMatchers(professors) {
  const matchersByPattern = new Map();
  professors.forEach((professor, index) => {
    if (!professor.firstName || !professor.lastName) return;
    const firstName = professor.firstName.trim();
    const lastName = professor.lastName.trim();
    const professorKey = String(professor.id || `${firstName} ${lastName}:${index}`);
    const pattern = getNamePattern(firstName, lastName);
    const patternKey = pattern.source;

    if (!matchersByPattern.has(patternKey)) {
      matchersByPattern.set(patternKey, {
        name: `${firstName} ${lastName}`,
        pattern,
        professorsById: new Map()
      });
    }
    matchersByPattern.get(patternKey).professorsById.set(professorKey, professor);
  });
  return [...matchersByPattern.values()];
}

function isAlreadyMarked(node) {
  return Boolean(node.parentElement?.closest(`.${MARKER_CLASS}`));
}

function markTextNode(textNode, professorMatchers) {
  const text = textNode.textContent;
  let matchedName = null;
  let matchedText = null;
  let matchedProfessors = new Map();

  for (const matcher of professorMatchers) {
    const match = matcher.pattern.exec(text);
    if (match) {
      if (!matchedText || match[0].length > matchedText.length) {
        matchedName = matcher.name;
        matchedText = match[0];
        matchedProfessors = new Map(matcher.professorsById);
      } else if (match[0] === matchedText) {
        for (const [professorId, professor] of matcher.professorsById) {
          matchedProfessors.set(professorId, professor);
        }
      }
    }
  }

  if (!matchedName) return null;

  const regex = new RegExp(`(${escapeRegex(matchedText)})`, "g");
  const parts = text.split(regex);
  if (parts.length <= 1) return null;

  const fragment = document.createDocumentFragment();
  const matchedProfessorList = [...matchedProfessors.values()];

  for (const part of parts) {
    if (part === matchedText) {
      const matchGroup = document.createElement("span");
      matchGroup.className = "professor-match-group";

      const markerButton = document.createElement("button");
      markerButton.type = "button";
      markerButton.className = MARKER_CLASS;
      markerButton.textContent = part;
      
      if (matchedProfessorList.length === 1) {
        markerButton.dataset.professorId = matchedProfessorList[0].id || "";
      }
      
      // Extract the surrounding text to find the course name (e.g., "Computer Science-22A")
      const contextElement = textNode.parentElement.closest('div, td, li, tr');
      const courseContext = contextElement ? contextElement.innerText.replace(/\n/g, ' ').trim() : "";
      
      // Save professors and their course context to the global array
      matchedProfessorList.forEach(p => {
        if (!pageProfessors.find(existing => existing.id === p.id)) {
          pageProfessors.push({ ...p, courseContext });
        }
      });

      markerButton.title = `Professor: ${matchedText}`;
      markerButton.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        
        const existingPopover = markerButton._professorPopover?.isConnected
          ? markerButton._professorPopover
          : null;
          
        document.querySelectorAll(".professor-popover").forEach((popover) => {
          if (popover !== existingPopover) popover.remove();
        });
        
        if (existingPopover) {
          existingPopover.remove();
          markerButton._professorPopover = null;
        } else {
          // Pass the markerButton and courseContext so the popover can position itself and tell the AI the course
          const popover = createProfessorPopover(
            matchedProfessorList,
            (professor) => { markerButton.dataset.professorId = professor.id || ""; },
            markerButton,
            courseContext
          );
          document.body.appendChild(popover);
          positionProfessorPopover(popover, markerButton);
          markerButton._professorPopover = popover;
        }
      });
      
      matchGroup.appendChild(markerButton);

      if (matchedProfessorList.length === 1) {
        const matchedProfessor = matchedProfessorList[0];
        const ratingTag = document.createElement("span");
        ratingTag.className = "professor-rating-tag";
        ratingTag.textContent = `★ ${matchedProfessor.avgRating}`;
        matchGroup.appendChild(ratingTag);
      } else if (matchedProfessorList.length > 1) {
        const ratingTag = document.createElement("span");
        ratingTag.className = "professor-rating-tag";
        ratingTag.textContent = "Multiple matches";
        matchGroup.appendChild(ratingTag);
      }

      fragment.appendChild(matchGroup);
    } else {
      fragment.appendChild(document.createTextNode(part));
    }
  }

  textNode.parentNode.replaceChild(fragment, textNode);
  return matchedName;
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getNamePattern(firstName, lastName) {
  const firstOrInitial = `(?:${escapeRegex(firstName)}|${escapeRegex(firstName.charAt(0))}\\.)`;
  const middleTokens = "[\\s\\S]{0,20}?";
  const forward = `${firstOrInitial}${middleTokens}${escapeRegex(lastName)}`;
  const reverse = `${escapeRegex(lastName)}${middleTokens}${firstOrInitial}`;
  return new RegExp(`(?:${forward}|${reverse})`);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>'"]/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;"
  }[character]));
}

function getProgressWidth(value, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.max(0, Math.min(100, (number / max) * 100));
}

function renderChatHistory(historyElement, history) {
  historyElement.replaceChildren();

  for (const message of history) {
    if (message.role !== "user" && message.role !== "assistant") continue;

    const messageBubble = document.createElement("div");
    messageBubble.className = `chat-message ${message.role === "user" ? "chat-message-user" : "chat-message-ai"}`;

    const label = document.createElement("div");
    label.className = "chat-message-label";
    label.textContent = message.role === "user" ? "You" : "AI";

    const text = document.createElement("div");
    text.className = "chat-message-text";
    text.textContent = message.content || "";

    messageBubble.append(label, text);
    historyElement.appendChild(messageBubble);
  }

  historyElement.scrollTop = historyElement.scrollHeight;
}

// --- MAIN POPOVER FUNCTION ---
function createProfessorDetailsPopover(professor, courseContext = "") {
  const popover = document.createElement("div");
  popover.className = "professor-popover";
  popover.setAttribute("role", "dialog");
  
  const ratingWidth = getProgressWidth(professor.avgRating, 5);
  const difficultyWidth = getProgressWidth(professor.avgDifficulty, 5);

  const profileLinkHtml = professor.legacyId 
    ? `<a class="professor-profile-link" href="https://www.ratemyprofessors.com/professor/${encodeURIComponent(professor.legacyId)}" target="_blank">Profile ↗</a>` 
    : '';

  popover.innerHTML = `
    <div>
      <strong>${escapeHtml(professor.firstName || "")} ${escapeHtml(professor.lastName || "")}</strong>
      ${profileLinkHtml}
    </div>
    <div class="professor-popover-subtitle">${escapeHtml(professor.department || "")}</div>

    <div class="professor-stat-box">
      <div class="professor-stat-row"><span>Rating</span><span>${escapeHtml(professor.avgRating ?? "N/A")}</span></div>
      <div class="professor-progress-track"><div class="professor-progress-bar" style="width: ${ratingWidth}%"></div></div>
    </div>
    <div class="professor-stat-box">
      <div class="professor-stat-row"><span>Difficulty</span><span>${escapeHtml(professor.avgDifficulty ?? "N/A")}</span></div>
      <div class="professor-progress-track"><div class="professor-progress-bar" style="width: ${difficultyWidth}%"></div></div>
    </div>
    
    <div class="professor-ai-section">
      <div class="professor-ai-suggestions">
        <button class="ai-suggestion-btn" data-prompt="Why did this professor get their specific rating?">🤔 Explain Rating</button>
        <button class="ai-suggestion-btn" data-prompt="What do students specifically say about exams, quizzes, homework, projects, and grading?">📝 Exams & Assignments</button>
        <button class="ai-suggestion-btn" data-action="compare" data-prompt="Compare this professor to other professors teaching the same course.">⚖️ Compare Same Course</button>
        <button class="ai-suggestion-btn" data-prompt="What is the overall workload, including time, reading, attendance, assignments, and exams?">📚 Overall Workload</button>
      </div>

      <input type="text" class="professor-ai-input" placeholder="Ask your own question..." />
      <button class="professor-ai-button">✨ Ask AI</button>
      <div class="professor-chat-history" aria-label="Conversation history"></div>
      <div class="professor-ai-response"></div>
    </div>
  `;

  setTimeout(async () => {
    const aiBtn = popover.querySelector(".professor-ai-button");
    const aiInput = popover.querySelector(".professor-ai-input");
    const aiResponse = popover.querySelector(".professor-ai-response");
    const chatHistory = popover.querySelector(".professor-chat-history");

    if (!aiBtn || !aiInput || !aiResponse || !chatHistory) return;

    const storageKey = `chat_${professor.id}`;
    const cached = await chrome.storage.local.get(storageKey);
    let history = cached[storageKey] || [];
    renderChatHistory(chatHistory, history);

    if (history.length > 0) {
      const lastUser = history.filter(m => m.role === "user").pop();
      const lastAI = history.filter(m => m.role === "assistant").pop();
      if (lastUser) aiInput.value = lastUser.content;
      if (lastAI) {
        aiResponse.textContent = lastAI.content;
        aiResponse.style.display = "block";
      }
    }

    const handleAIRequest = async () => {
      const question = aiInput.value.trim();
      if (!question) return;

      // If this exact question was already answered for this professor, show
      // the saved answer instead of calling the AI again.
      for (let index = history.length - 2; index >= 0; index -= 2) {
        if (history[index]?.role === "user" && history[index].content === question) {
          const savedAnswer = history[index + 1]?.content;
          if (savedAnswer) {
            aiResponse.style.display = "block";
            aiResponse.textContent = savedAnswer;
            renderChatHistory(chatHistory, history);
            return;
          }
        }
      }

      aiBtn.disabled = true;
      aiBtn.textContent = "Analyzing...";
      aiResponse.style.display = "block";
      aiResponse.textContent = "🤖 Thinking...";
      activeComparisonResponse = aiResponse;

      try {
        // Pass courseContext to the AI
        const answer = await runAIAgent(professor, question, history, courseContext);
        aiResponse.textContent = answer;
        
        history.push({ role: "user", content: question });
        history.push({ role: "assistant", content: answer });
        if (history.length > 10) history.splice(0, 2); 
        
        await chrome.storage.local.set({ [storageKey]: history });
        renderChatHistory(chatHistory, history);
        aiResponse.style.display = "none";
        
      } catch (error) {
        aiResponse.textContent = "Error. Check API Key.";
      } finally {
        activeComparisonResponse = null;
        aiBtn.disabled = false;
        aiBtn.textContent = "✨ Ask AI";
      }
    };

    const handleComparisonRequest = async () => {
      aiBtn.disabled = true;
      aiBtn.textContent = "Comparing...";
      aiResponse.style.display = "block";
      aiResponse.textContent = "🤖 Finding professors for this course...";
      activeComparisonResponse = aiResponse;

      try {
        const answer = await runAIAgent(
          professor,
          "Compare this professor to other professors teaching the same course.",
          history,
          courseContext,
          true
        );
        aiResponse.textContent = answer;

        history.push({
          role: "user",
          content: "Compare this professor to other professors teaching the same course."
        });
        history.push({ role: "assistant", content: answer });
        if (history.length > 10) history.splice(0, 2);
        await chrome.storage.local.set({ [storageKey]: history });
        renderChatHistory(chatHistory, history);
        aiResponse.style.display = "none";
      } finally {
        activeComparisonResponse = null;
        aiBtn.disabled = false;
        aiBtn.textContent = "✨ Ask AI";
      }
    };

    aiBtn.addEventListener("click", handleAIRequest);
    aiInput.addEventListener("keypress", (e) => { if (e.key === "Enter") handleAIRequest(); });

    popover.querySelectorAll(".ai-suggestion-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        aiInput.value = btn.dataset.prompt;
        if (btn.dataset.action === "compare") {
          handleComparisonRequest();
        } else {
          handleAIRequest();
        }
      });
    });
  }, 10); 

  return popover;
}

// --- CHOOSER POPOVER (Multiple Matches) ---
function createProfessorPopover(professors, onSelect, marker, courseContext = "") {
  if (professors.length === 1) {
    onSelect?.(professors[0]);
    return createProfessorDetailsPopover(professors[0], courseContext);
  }

  const popover = document.createElement("div");
  popover.className = "professor-popover";
  popover.setAttribute("role", "dialog");

  const heading = document.createElement("strong");
  heading.textContent = "Select professor";
  popover.appendChild(heading);

  const subtitle = document.createElement("div");
  subtitle.className = "professor-popover-subtitle";
  subtitle.textContent = "Multiple professors match this name.";
  popover.appendChild(subtitle);

  for (const professor of professors) {
    const choice = document.createElement("button");
    choice.type = "button";
    choice.className = "professor-choice";
    choice.textContent = [
      `${professor.firstName || ""} ${professor.lastName || ""}`.trim(),
      professor.department || "Department unavailable"
    ].join(" - ");
    choice.addEventListener("click", (event) => {
      event.stopPropagation();
      onSelect?.(professor);
      const newPopover = createProfessorDetailsPopover(professor, courseContext);
      popover.replaceWith(newPopover);
      // Re-position the new popover relative to the marker button!
      if (marker) positionProfessorPopover(newPopover, marker);
    });
    popover.appendChild(choice);
  }

  return popover;
}

function positionProfessorPopover(popover, marker) {
  const padding = 8;
  const gap = 8;
  const markerRect = marker.getBoundingClientRect();
  const scrollX = window.scrollX || window.pageXOffset;
  const scrollY = window.scrollY || window.pageYOffset;

  popover.style.visibility = "hidden";
  const popoverRect = popover.getBoundingClientRect();
  const width = popoverRect.width;
  const height = popoverRect.height;

  let left = markerRect.left + scrollX;
  left = Math.min(left, window.innerWidth + scrollX - width - padding);
  left = Math.max(left, scrollX + padding);

  let top = markerRect.top + scrollY - height - gap;
  if (top < scrollY + padding) {
    top = markerRect.bottom + scrollY + gap;
  }
  top = Math.min(top, window.innerHeight + scrollY - height - padding);
  top = Math.max(top, scrollY + padding);

  popover.style.left = `${left}px`;
  popover.style.top = `${top}px`;
  popover.style.visibility = "visible";
}

function markProfessorsOnPage(professorMatchers) {
  const walker = document.createTreeWalker(
    document.body,
    NodeFilter.SHOW_TEXT,
    {
      acceptNode(node) {
        if (!node.textContent || !node.textContent.trim()) return NodeFilter.FILTER_REJECT;
        if (node.parentElement?.closest("script, style, .professor-popover")) return NodeFilter.FILTER_REJECT;
        if (isAlreadyMarked(node)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    }
  );

  const textNodes = [];
  let node;
  while ((node = walker.nextNode())) {
    textNodes.push(node);
  }

  const matchedNames = [];
  for (const textNode of textNodes) {
    const matchedName = markTextNode(textNode, professorMatchers);
    if (matchedName) {
      matchedNames.push(matchedName);
    }
  }

  return matchedNames;
}

async function scanPageForProfessors() {
  if (isScanning) return;
  isScanning = true;

  try {
    const professors = await getSavedProfessors();
    if (!professors || professors.length === 0) return; 

    const professorMatchers = buildProfessorMatchers(professors);
    const bodyText = document.body.textContent || "";
    const comparableBodyText = bodyText.trim();
    
    const potentialMatches = professorMatchers.filter((matcher) =>
      matcher.pattern.test(comparableBodyText)
    );

    pageProfessors = []; // Clear global array before populating

    if (potentialMatches.length === 0) return; 

    const matches = markProfessorsOnPage(potentialMatches);
    pageObserver.takeRecords();
  } catch (error) {
    console.error("Professor Match content script error:", error);
  } finally {
    isScanning = false;
  }
}

let isScanning = false;
let scanTimer = null;

document.addEventListener("click", (event) => {
  if (!(event.target instanceof Element)) return;
  if (event.target.closest(`.${MARKER_CLASS}`) || event.target.closest(".professor-popover")) {
    return;
  }

  document.querySelectorAll(".professor-popover").forEach((popover) => {
    popover.remove();
  });
});

function scheduleScan() {
  if (scanTimer !== null) window.clearTimeout(scanTimer);
  scanTimer = window.setTimeout(() => {
    scanTimer = null;
    scanPageForProfessors();
  }, 250);
}

const pageObserver = new MutationObserver((mutations) => {
  if (isScanning) return;
  const pageChanged = mutations.some((mutation) => mutation.type === "childList" || mutation.type === "characterData");
  if (pageChanged) scheduleScan();
});

async function startExtension() {
  const allowed = await isAllowedSite();
  if (!allowed) return; 

  pageObserver.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true
  });

  scanPageForProfessors();
}

startExtension();

// Content script: scans web pages for professor names from saved storage and marks them
console.log("Professor Finder content.js started");
const MARKER_CLASS = "professor-match-marker";

// Remove a popover and notify the sidebar only when the primary popover goes
// away. Comparison cards do not own the assistant lifecycle.
function removeProfessorPopover(popover) {
  if (!popover) return;
  if (!popover.classList.contains("professor-comparison-popover")) {
    window.professorSidebar?.handlePrimaryPopoverRemoved?.();
  }
  popover.remove();
}

async function isAllowedSite() {
  const hostname = window.location.hostname.toLowerCase();
  const { eduSitesEnabled = true, allowedDomains = [] } = await chrome.storage.local.get([
    "eduSitesEnabled",
    "allowedDomains"
  ]);

  if (hostname.endsWith(".edu")) return eduSitesEnabled;
  
  return allowedDomains.some(domain => 
    hostname === domain || hostname.endsWith("." + domain)
  );
}

async function getSavedProfessors() {
  const result = await chrome.storage.local.get("professors");
  return result.professors || [];
}

// Tool bridge for page context. The background worker requests this only when
// the user's question depends on text visible on the current webpage.
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action !== "GET_CURRENT_PAGE_TEXT") return;

  try {
    const pageClone = document.body.cloneNode(true);
    pageClone.querySelectorAll("#professor-match-ai-sidebar, .professor-popover, script, style, noscript")
      .forEach((element) => element.remove());

    const text = (pageClone.innerText || pageClone.textContent || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 24000);

    sendResponse({
      success: true,
      title: document.title,
      url: window.location.href,
      text
    });
  } catch (error) {
    sendResponse({ success: false, error: error.message });
  }

  return true;
});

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
      
      markerButton.title = `Professor: ${matchedText}`;
      markerButton.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        
        const existingPopover = markerButton._professorPopover?.isConnected
          ? markerButton._professorPopover
          : null;
          
        document.querySelectorAll(".professor-popover").forEach((popover) => {
          if (popover !== existingPopover) removeProfessorPopover(popover);
        });
        
        if (existingPopover) {
          removeProfessorPopover(existingPopover);
          markerButton._professorPopover = null;
        } else {
          const popover = createProfessorPopover(
            matchedProfessorList,
            (professor) => { markerButton.dataset.professorId = professor.id || ""; },
            markerButton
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

// Build the read-only metadata card used for the selected comparison professor.
// Action controls are intentionally excluded so this card stays a mirror of
// the basic profile data only.
function createComparisonPopover(primaryPopover, professor) {
  const comparison = document.createElement("div");
  comparison.className = "professor-popover professor-comparison-popover";
  comparison.setAttribute("role", "dialog");

  const courses = Array.isArray(professor.courses) ? professor.courses : [];
  const coursesHtml = courses.length
    ? courses.map((course) => `<span class="professor-course-label">${escapeHtml(course)}</span>`).join("")
    : `<span class="professor-courses-empty">No course data available</span>`;
  const profileLinkHtml = professor.legacyId
    ? `<a class="professor-profile-link" href="https://www.ratemyprofessors.com/professor/${encodeURIComponent(professor.legacyId)}" target="_blank" rel="noopener noreferrer">View Full Profile ↗</a>`
    : "";

  comparison.innerHTML = `
    <div class="professor-popover-header">
      <strong>${escapeHtml(professor.firstName || "")} ${escapeHtml(professor.lastName || "")}</strong>
    </div>
    <div class="professor-popover-subtitle">${escapeHtml(professor.department || "")}</div>
    <div class="professor-courses" aria-label="Courses taught">${coursesHtml}</div>
    <div class="professor-stat-box">
      <div class="professor-stat-row"><span>Rating</span><span>${escapeHtml(professor.avgRating ?? "N/A")}</span></div>
      <div class="professor-progress-track"><div class="professor-progress-bar" style="width: ${getProgressWidth(professor.avgRating, 5)}%"></div></div>
    </div>
    <div class="professor-stat-box">
      <div class="professor-stat-row"><span>Difficulty</span><span>${escapeHtml(professor.avgDifficulty ?? "N/A")}</span></div>
      <div class="professor-progress-track"><div class="professor-progress-bar" style="width: ${getProgressWidth(professor.avgDifficulty, 5)}%"></div></div>
    </div>
    ${profileLinkHtml}
  `;

  document.body.appendChild(comparison);
  positionComparisonPopover(primaryPopover, comparison);
  return comparison;
}

// Place the comparison card beside the original card, switching sides when
// there is not enough room on the right edge of the viewport.
function positionComparisonPopover(primaryPopover, comparison) {
  const padding = 8;
  const gap = 10;
  const primaryRect = primaryPopover.getBoundingClientRect();
  const comparisonRect = comparison.getBoundingClientRect();
  const width = comparisonRect.width;

  let left = primaryRect.right + gap;
  if (left + width > window.innerWidth - padding) {
    left = primaryRect.left - width - gap;
  }
  left = Math.max(padding, Math.min(left, window.innerWidth - width - padding));

  const height = comparisonRect.height;
  let top = primaryRect.top;
  top = Math.max(padding, Math.min(top, window.innerHeight - height - padding));

  comparison.style.left = `${left}px`;
  comparison.style.top = `${top}px`;
}

// --- MAIN POPOVER FUNCTION ---
function createProfessorDetailsPopover(professor) {
  const popover = document.createElement("div");
  popover.className = "professor-popover";
  popover.setAttribute("role", "dialog");
  
  const ratingWidth = getProgressWidth(professor.avgRating, 5);
  const difficultyWidth = getProgressWidth(professor.avgDifficulty, 5);
  // Courses are already normalized during onboarding, so rendering is just a
  // compact row of safe text labels.
  const courses = Array.isArray(professor.courses) ? professor.courses : [];
  const coursesHtml = courses.length
    ? courses.map((course) => `<span class="professor-course-label">${escapeHtml(course)}</span>`).join("")
    : `<span class="professor-courses-empty">No course data available</span>`;

  const profileLinkHtml = professor.legacyId 
    ? `<a class="professor-profile-link" href="https://www.ratemyprofessors.com/professor/${encodeURIComponent(professor.legacyId)}" target="_blank" rel="noopener noreferrer">View Full Profile ↗</a>`
    : '';

  popover.innerHTML = `
    <div class="professor-popover-header">
      <strong>${escapeHtml(professor.firstName || "")} ${escapeHtml(professor.lastName || "")}</strong>
      <select class="professor-compare-select" aria-label="Compare with another professor">
        <option value="">Compare</option>
      </select>
    </div>
    <div class="professor-popover-subtitle">${escapeHtml(professor.department || "")}</div>

    <div class="professor-courses" aria-label="Courses taught">
      ${coursesHtml}
    </div>

    <div class="professor-stat-box">
      <div class="professor-stat-row"><span>Rating</span><span>${escapeHtml(professor.avgRating ?? "N/A")}</span></div>
      <div class="professor-progress-track"><div class="professor-progress-bar" style="width: ${ratingWidth}%"></div></div>
    </div>
    <div class="professor-stat-box">
      <div class="professor-stat-row"><span>Difficulty</span><span>${escapeHtml(professor.avgDifficulty ?? "N/A")}</span></div>
      <div class="professor-progress-track"><div class="professor-progress-bar" style="width: ${difficultyWidth}%"></div></div>
    </div>

    ${profileLinkHtml}
  `;

  const compareSelect = popover.querySelector(".professor-compare-select");
  let matchingProfessors = [];
  let matchesLoaded = false;
  let matchesLoading = false;

  // Populate the native select only when the user opens it. Matching uses
  // stored course arrays, so this stays local and avoids review/API requests.
  const loadMatchingProfessors = async () => {
    if (matchesLoaded || matchesLoading) return;
    matchesLoading = true;
    compareSelect.disabled = true;
    compareSelect.options[0].textContent = "Loading...";

    try {
      const stored = await chrome.storage.local.get("professors");
      const allProfessors = Array.isArray(stored.professors) ? stored.professors : [];
      const professorCourses = new Set(courses);
      matchingProfessors = allProfessors
        .filter((candidate) => String(candidate.id) !== String(professor.id))
        .map((candidate) => ({
          candidate,
          matchingCourses: (Array.isArray(candidate.courses) ? candidate.courses : [])
            .filter((course) => professorCourses.has(course))
        }))
        .filter(({ matchingCourses }) => matchingCourses.length > 0)
        .sort((a, b) => `${a.candidate.lastName || ""} ${a.candidate.firstName || ""}`
          .localeCompare(`${b.candidate.lastName || ""} ${b.candidate.firstName || ""}`));

      for (const { candidate, matchingCourses } of matchingProfessors) {
        const option = document.createElement("option");
        option.value = String(candidate.id || "");
        option.textContent = `${candidate.firstName || ""} ${candidate.lastName || ""} (${matchingCourses.join(", ")})`.trim();
        compareSelect.appendChild(option);
      }

      compareSelect.options[0].textContent = matchingProfessors.length
        ? "Compare"
        : "No matches";
      matchesLoaded = true;
    } catch (error) {
      compareSelect.options[0].textContent = "Could not load";
    } finally {
      matchesLoading = false;
      compareSelect.disabled = false;
    }
  };

  compareSelect.addEventListener("change", () => {
    if (!compareSelect.value) {
      document.querySelectorAll(".professor-comparison-popover").forEach((card) => card.remove());
      window.professorSidebar?.setComparisonContext?.(professor, null);
      return;
    }

    const selectedMatch = matchingProfessors.find(
      ({ candidate }) => String(candidate.id || "") === compareSelect.value
    );
    if (!selectedMatch) return;
    const { candidate: selectedProfessor } = selectedMatch;

    document.querySelectorAll(".professor-comparison-popover").forEach((card) => card.remove());
    createComparisonPopover(popover, selectedProfessor);
    window.professorSidebar?.setComparisonContext?.(professor, selectedProfessor);

    // Keep the selection available to any future comparison/AI action.
    popover.dispatchEvent(new CustomEvent("professor-compare-selected", {
      bubbles: true,
      detail: { professor, selectedProfessor }
    }));
  });

  // Preload matching professors while the popover is opening so the select is
  // ready immediately when the user wants to compare.
  loadMatchingProfessors();

  const sidebarTrigger = window.professorSidebar?.createTrigger?.(professor);
  if (sidebarTrigger) {
    popover.appendChild(sidebarTrigger);
  }

  return popover;
}

// --- CHOOSER POPOVER (Multiple Matches) ---
function createProfessorPopover(professors, onSelect, marker) {
  if (professors.length === 1) {
    onSelect?.(professors[0]);
    return createProfessorDetailsPopover(professors[0]);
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
      const newPopover = createProfessorDetailsPopover(professor);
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
  const markerRect = marker.getBoundingClientRect();

  popover.style.visibility = "hidden";
  const popoverRect = popover.getBoundingClientRect();
  const width = popoverRect.width;
  const height = popoverRect.height;

  // The popover is fixed, so use viewport coordinates directly. Adding page
  // scroll offsets here would move it away from the clicked marker on pages
  // with their own scrolling/layout containers.
  let left = markerRect.left;
  left = Math.min(left, window.innerWidth - width - padding);
  left = Math.max(left, padding);

  // Center the popover on the clicked row so it stays visually connected to
  // the professor, then keep it inside the current viewport when possible.
  let top = markerRect.top + (markerRect.height / 2) - (height / 2);
  const viewportTop = padding;
  const viewportBottom = window.innerHeight - height - padding;
  top = Math.max(viewportTop, Math.min(top, viewportBottom));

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
        if (node.parentElement?.closest("script, style, .professor-popover, #professor-match-ai-sidebar")) {
          return NodeFilter.FILTER_REJECT;
        }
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

    if (potentialMatches.length === 0) return; 

    const matches = markProfessorsOnPage(potentialMatches);
    pageObserver.takeRecords();
  } catch (error) {
    console.error("Professor Finder content script error:", error);
  } finally {
    isScanning = false;
  }
}

let isScanning = false;
let scanTimer = null;

document.addEventListener("click", (event) => {
  if (!(event.target instanceof Element)) return;
  if (event.target.closest(`.${MARKER_CLASS}`) ||
      event.target.closest(".professor-popover") ||
      event.target.closest(".professor-comparison-popover") ||
      event.target.closest("#professor-match-ai-sidebar")) {
    return;
  }

    document.querySelectorAll(".professor-popover").forEach((popover) => {
      removeProfessorPopover(popover);
  });
  document.querySelectorAll(".professor-comparison-popover").forEach((popover) => {
    removeProfessorPopover(popover);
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
  const pageChanged = mutations.some((mutation) => {
    if (mutation.type !== "childList" && mutation.type !== "characterData") return false;

    const target = mutation.target instanceof Element
      ? mutation.target
      : mutation.target.parentElement;
    if (target?.closest("#professor-match-ai-sidebar")) return false;

    if (mutation.type === "childList") {
      return Array.from(mutation.addedNodes).some((node) => {
        if (!(node instanceof Element)) return true;
        return !node.closest("#professor-match-ai-sidebar") &&
          !node.querySelector("#professor-match-ai-sidebar");
      });
    }

    return true;
  });
  if (pageChanged) scheduleScan();
});

function removeProfessorMarkers() {
  document.querySelectorAll(".professor-match-group").forEach((group) => {
    const markerText = group.querySelector(`.${MARKER_CLASS}`)?.textContent || group.textContent || "";
    group.replaceWith(document.createTextNode(markerText));
  });
}

function stopExtension() {
  pageObserver.disconnect();
  if (scanTimer !== null) {
    window.clearTimeout(scanTimer);
    scanTimer = null;
  }

  document.querySelectorAll(".professor-popover").forEach(removeProfessorPopover);
  document.querySelector("#professor-match-ai-sidebar")?.remove();
  removeProfessorMarkers();
}

async function startExtension() {
  const allowed = await isAllowedSite();
  if (!allowed) {
    stopExtension();
    return;
  }

  pageObserver.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true
  });

  scanPageForProfessors();
}

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local" || !changes.eduSitesEnabled) return;
  if (!window.location.hostname.toLowerCase().endsWith(".edu")) return;

  if (changes.eduSitesEnabled.newValue === false) {
    stopExtension();
  } else {
    startExtension();
  }
});

startExtension();

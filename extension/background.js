// Background service worker

const PROFESSOR_FINDER_BACKEND_URL = "https://api.professorfinder.app/v1/ai";

// Send a live status update to the sidebar while the agent is working.
function sendAIProgress(sender, message) {
  if (!sender?.tab?.id) return;

  chrome.tabs.sendMessage(
    sender.tab.id,
    { action: "AI_PROGRESS", message },
    { frameId: sender.frameId }
  ).catch(() => {
    // The page may have closed while the request was running.
  });
}

async function readBackendAgentStream(response, sender) {
  if (!response.body) throw new Error("The backend returned no response stream.");

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let answer = "";
  let usage = null;

  const handleEvent = (eventText) => {
    const eventName = eventText.match(/^event:\s*(.+)$/m)?.[1]?.trim();
    const dataLine = eventText.split(/\r?\n/).find((line) => line.startsWith("data:"));
    if (!dataLine) return;

    const data = JSON.parse(dataLine.slice(5).trim());
    if (eventName === "progress") {
      if (typeof data.message === "string") sendAIProgress(sender, data.message);
    } else if (eventName === "token") {
      if (typeof data.text === "string") answer += data.text;
    } else if (eventName === "done") {
      if (typeof data.answer === "string") answer = data.answer;
      usage = data.usage ? {
        promptTokens: Number(data.usage.prompt_tokens ?? data.usage.promptTokens ?? data.usage.promptTokenCount ?? 0),
        completionTokens: Number(data.usage.completion_tokens ?? data.usage.completionTokens ?? data.usage.candidatesTokenCount ?? 0),
        totalTokens: Number(data.usage.total_tokens ?? data.usage.totalTokens ?? data.usage.totalTokenCount ?? 0)
      } : null;
    } else if (eventName === "error") {
      throw new Error(data.error || "The backend agent failed.");
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
    const events = buffer.split(/\r?\n\r?\n/);
    buffer = events.pop() || "";
    for (const eventText of events) {
      if (eventText.trim()) handleEvent(eventText);
    }
    if (done) break;
  }

  if (buffer.trim()) handleEvent(buffer);
  return { answer: answer || "The backend returned an empty answer.", usage };
}

async function getFrontendAgentData(professor, comparisonProfessors, userQuestion, pageContext, conversationContext) {
  const frontendData = await chrome.storage.local.get(null);
  return {
    // Send the full professor directory for agent tool calls, while keeping
    // unrelated local settings such as allowed domains on the user's device.
    professors: Array.isArray(frontendData.professors) ? frontendData.professors : [],
    schoolName: typeof frontendData.schoolName === "string" ? frontendData.schoolName : "",
    professor,
    comparisonProfessors: Array.isArray(comparisonProfessors) ? comparisonProfessors : [],
    pageContext: pageContext || { title: "", url: "", text: "" },
    userQuestion: String(userQuestion || ""),
    conversationContext: conversationContext || { messages: [], auditTrail: [] }
  };
}

async function runAIAgentFromBackground({ professor, userQuestion, comparisonProfessors = [], pageContext, conversationContext = {} }, sender) {
	const startedAt = performance.now();
  sendAIProgress(sender, "Preparing context for the backend agent...");
  const payload = await getFrontendAgentData(professor, comparisonProfessors, userQuestion, pageContext, conversationContext);

  let response;
  try {
    response = await fetch(PROFESSOR_FINDER_BACKEND_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
  } catch (error) {
    throw new Error("Could not reach the Professor Finder backend. Start the Worker or check its URL.");
  }

  if (!response.ok) {
    let message = `Backend request failed (${response.status}).`;
    try {
      const data = await response.json();
      if (data?.error) message = data.error;
    } catch (error) {
      // Keep the status-based error.
    }
    throw new Error(message);
  }

  const result = await readBackendAgentStream(response, sender);
  return { ...result, elapsedMs: Math.round(performance.now() - startedAt) };
}

// Open onboarding on first install
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === "install") {
    chrome.tabs.create({
      url: chrome.runtime.getURL("onboarding.html")
    });
  }
});

// --- TTL REFRESH LOGIC ---
// Onboarding/refresh query: load each professor's metadata and course codes
// once so the sidebar and AI do not need to rediscover them from reviews.
const ALL_TEACHERS_QUERY = `
  query AllSchoolTeachers(
    $query: TeacherSearchQuery!
    $first: Int
    $after: String
  ) {
    newSearch {
      teachers(query: $query, first: $first, after: $after) {
        edges {
          node {
            id legacyId firstName lastName department 
            avgRating avgDifficulty numRatings wouldTakeAgainPercent
            courseCodes { courseName }
          }
        }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
`;

// --- TTL REFRESH LOGIC ---
// Fetch every professor for a school and normalize course codes into a small
// deduplicated array stored on each professor object.
async function fetchAllProfessors(schoolId) {
  const allProfessors = [];
  let after = null;

  while (true) {
    const response = await fetch("https://www.ratemyprofessors.com/graphql", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        operationName: "AllSchoolTeachers",
        query: ALL_TEACHERS_QUERY,
        variables: {
          query: { text: "", schoolID: schoolId },
          first: 1000,
          after
        }
      })
    });

    if (!response.ok) throw new Error(`Status ${response.status}`);

    const result = await response.json();
    const teachers = result.data?.newSearch?.teachers;
    if (!teachers) throw new Error("Unexpected response");

    allProfessors.push(
      ...teachers.edges.map((edge) => {
        const { courseCodes, ...metadata } = edge.node;
        return {
          ...metadata,
          courses: [
            ...new Set(
              (courseCodes || [])
                .map((course) => String(course.courseName || "")
                  .toUpperCase()
                  .replace(/[^A-Z0-9]/g, ""))
                .filter(Boolean)
            )
          ]
        };
      })
    );

    if (!teachers.pageInfo.hasNextPage) break;
    after = teachers.pageInfo.endCursor;
  }
  return allProfessors;
}

chrome.runtime.onStartup.addListener(async () => {
  const { schoolId, professorsLoadedAt } = await chrome.storage.local.get(["schoolId", "professorsLoadedAt"]);
  if (!schoolId) return;

  const THIRTY_DAYS = 30 * 24 * 60 * 60 * 1000;
  const isStale = !professorsLoadedAt || (Date.now() - professorsLoadedAt > THIRTY_DAYS);

  if (isStale) {
    try {
      const allProfessors = await fetchAllProfessors(schoolId);
      await chrome.storage.local.set({
        professors: allProfessors,
        professorsLoadedAt: Date.now(),
        totalProfessors: allProfessors.length
      });
      console.log("Background refresh complete.");
    } catch (error) {
      console.error("Failed to auto-refresh professors:", error);
    }
  }
});

// --- MESSAGE LISTENER FOR AI REQUESTS ---
// The content/sidebar script calls this bridge; the service worker forwards
// context to the backend and streams the result back.
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "RUN_AI_AGENT") {
    runAIAgentFromBackground(request, sender)
      .then((result) => sendResponse({ success: true, answer: result.answer, usage: result.usage, elapsedMs: result.elapsedMs }))
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

});

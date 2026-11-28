// Background service worker

const AI_TOOLS = [
  {
    type: "function",
    function: {
      name: "fetch_professor_reviews",
      description: "Fetch review evidence including course, grade, attendance, tags, and comments. Use this for exams, homework, workload, or rating questions.",
      parameters: {
        type: "object",
        properties: { professorId: { type: "string" } },
        required: ["professorId"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "search_professors_by_course",
      description: "Search the entire selected school by inspecting professor reviews for a specific course, not just the current webpage.",
      parameters: {
        type: "object",
        properties: { courseName: { type: "string" } },
        required: ["courseName"]
      }
    }
  }
];

async function runAIAgentFromBackground({ professor, userQuestion, history = [], courseContext = "" }) {
  const { apiKey } = await chrome.storage.local.get("apiKey");
  if (!apiKey || !apiKey.startsWith("sk-or-")) {
    throw new Error("Please save a valid OpenRouter API key in the extension popup.");
  }

  const messages = [
    {
      role: "system",
      content: `You are an academic advisor analyzing Professor ${professor.firstName || ""} ${professor.lastName || ""}.
      Professor ID: ${professor.id}.
      Page course context: ${courseContext || "not available"}.
      Use tools when the answer depends on reviews or comparisons. For exams and homework, focus on assessment evidence such as tests, quizzes, assignments, projects, and grading. For overall workload, summarize all workload signals, including time, reading, attendance, assignments, and exams. For either type of question, call fetch_professor_reviews first. Do not invent facts or treat one student's comment as universal.
      For a same-course comparison, identify the course from the reviews, page context, or user's message, then call search_professors_by_course. This searches the selected school, not only the current webpage. Exclude the current professor and compare rating, difficulty, workload, exams, homework, attendance, and review count. If the tool returns no matches, say that RMP has no matching course reviews; do not claim that nobody teaches the course.`
    },
    ...history,
    { role: "user", content: userQuestion }
  ];

  for (let turn = 0; turn < 4; turn++) {
    const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: "google/gemini-2.5-flash",
        messages,
        tools: AI_TOOLS,
        tool_choice: "auto",
        max_tokens: 1000
      })
    });

    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.error?.message || `OpenRouter request failed (${response.status}).`);
    }

    const aiMessage = data.choices?.[0]?.message;
    if (!aiMessage) throw new Error("OpenRouter returned no assistant message.");

    if (!aiMessage.tool_calls?.length) {
      return aiMessage.content || "The AI returned an empty answer.";
    }

    messages.push(aiMessage);
    for (const toolCall of aiMessage.tool_calls) {
      const args = JSON.parse(toolCall.function.arguments || "{}");
      let toolResult;

      if (toolCall.function.name === "fetch_professor_reviews") {
        toolResult = await fetchProfessorReviewsFromBackground(args.professorId || professor.id);
      } else if (toolCall.function.name === "search_professors_by_course") {
        toolResult = await searchProfsByCourse(args.courseName);
      } else {
        toolResult = { error: `Unknown tool: ${toolCall.function.name}` };
      }

      messages.push({
        role: "tool",
        tool_call_id: toolCall.id,
        name: toolCall.function.name,
        content: JSON.stringify(toolResult)
      });
    }
  }

  return "I could not finish the tool-assisted answer. Please try again.";
}

// Open onboarding on first install
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === "install") {
    chrome.tabs.create({
      url: chrome.runtime.getURL("onboarding.html")
    });
  }
});

// TTL refresh logic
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
          }
        }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
`;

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

    allProfessors.push(...teachers.edges.map((edge) => edge.node));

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

// Message listener for AI tools
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "RUN_AI_AGENT") {
    runAIAgentFromBackground(request)
      .then((answer) => sendResponse({ success: true, answer }))
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (request.action === "FETCH_RMP_REVIEWS") {
    fetchProfessorReviewsFromBackground(request.professorId)
      .then((reviews) => sendResponse({ success: true, reviews }))
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true; // Keep message channel open
  }

  if (request.action === "SEARCH_COURSE_PROFS") {
    searchProfsByCourse(request.courseName)
      .then((data) => sendResponse({ success: true, data }))
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true; 
  }
});

// API fetch functions

// Fetch rich data (tags, grades) so the AI can answer questions
async function fetchProfessorReviewsFromBackground(professorId) {
  const query = `
    query TeacherRatingsQuery($id: ID!, $first: Int!) {
      node(id: $id) {
        ... on Teacher {
          ratings(first: $first) {
            edges {
              node {
                comment class grade wouldTakeAgain attendanceMandatory ratingTags
              }
            }
          }
        }
      }
    }
  `;

  const response = await fetch("https://www.ratemyprofessors.com/graphql", {
    method: "POST",
    headers: { 
      "Content-Type": "application/json",
      "Authorization": "Basic dGVzdDp0ZXN0" 
    },
    body: JSON.stringify({
      operationName: "TeacherRatingsQuery",
      query: query,
      variables: { id: professorId, first: 30 }
    })
  });

  if (!response.ok) throw new Error(`RMP status ${response.status}`);

  const result = await response.json();
  if (result.errors?.length) {
    throw new Error(`RMP rejected the review query: ${result.errors.map(error => error.message).join("; ")}`);
  }

  const reviews = result.data?.node?.ratings?.edges || [];
  if (reviews.length === 0) return ["No reviews found on RMP for this professor."];

  // Format into string so AI can read all details
  return reviews.map(edge => {
    const r = edge.node;
    let parts = [];
    if (r.class) parts.push(`Course: ${r.class}`);
    if (r.grade && r.grade !== "Not sure yet") parts.push(`Grade: ${r.grade}`);
    if (r.attendanceMandatory && r.attendanceMandatory !== "Not sure yet") {
      parts.push(`Attendance: ${r.attendanceMandatory}`);
    }
    if (r.ratingTags) {
      const tags = Array.isArray(r.ratingTags) ? r.ratingTags.join(", ") : r.ratingTags;
      if (tags) parts.push(`Tags: ${tags}`);
    }
    if (r.comment && r.comment.trim() !== "") parts.push(`Comment: "${r.comment.trim()}"`);
    return parts.join(" | ");
  });
}

function normalizeCourseName(value) {
  return String(value || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

// Search the entire selected school by checking course names in reviews.
async function searchProfsByCourse(courseName) {
  const targetCourse = normalizeCourseName(courseName);
  if (!targetCourse) throw new Error("No course code was provided.");

  const { professors = [] } = await chrome.storage.local.get("professors");
  if (!professors.length) throw new Error("No professors are loaded for the selected school.");

  const matches = [];
  let failedCount = 0;
  const batchSize = 6;

  for (let start = 0; start < professors.length; start += batchSize) {
    const batch = professors.slice(start, start + batchSize);
    const results = await Promise.all(batch.map(async (professor) => {
      try {
        const reviewLines = await fetchProfessorReviewsFromBackground(professor.id);
        const courseReviews = reviewLines.filter((line) => {
          const match = line.match(/Course:\s*([^|]+)/i);
          return match && normalizeCourseName(match[1]) === targetCourse;
        });

        if (!courseReviews.length) return null;
        return {
          id: professor.id,
          firstName: professor.firstName,
          lastName: professor.lastName,
          department: professor.department,
          avgRating: professor.avgRating,
          avgDifficulty: professor.avgDifficulty,
          numRatings: professor.numRatings,
          course: courseName,
          courseReviewCount: courseReviews.length,
          courseReviews: courseReviews.slice(0, 10)
        };
      } catch (error) {
        failedCount++;
        console.warn(`Could not inspect ${professor.firstName} ${professor.lastName}:`, error.message);
        return null;
      }
    }));

    matches.push(...results.filter(Boolean));
  }

  if (!matches.length && failedCount > 0) {
    throw new Error(`RMP review requests failed for ${failedCount} professors. The comparison cannot be trusted yet.`);
  }

  return matches
    .sort((a, b) => (b.avgRating || 0) - (a.avgRating || 0))
    .slice(0, 10);
}

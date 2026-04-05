const state = {
  apiBase:
    window.location.protocol === "file:" ||
    window.location.port !== "3000"
      ? "http://localhost:3000"
      : "",
  csrfToken: "",
  authToken: localStorage.getItem("auth_token") || "",
  user: null,
  dirty: false,
  saving: false,
  saveTimeout: null
};
let apiFallbackTried = false;
const externalScriptsLoaded = new Set();

function getPage() {
  return document.body.dataset.page || "";
}

function getCookie(name) {
  const match = document.cookie.match(new RegExp(`(^| )${name}=([^;]+)`));
  return match ? decodeURIComponent(match[2]) : "";
}

function setMessage(el, message, type = "info") {
  if (!el) {
    return;
  }
  el.textContent = message;
  el.className = `form-message ${type}`;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function getFormValue(form, name) {
  const formData = new FormData(form);
  return String(formData.get(name) || "").trim();
}

function getFormChecked(form, name) {
  const formData = new FormData(form);
  return formData.get(name) === "on";
}

function loadExternalScript(src) {
  if (externalScriptsLoaded.has(src)) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing) {
      externalScriptsLoaded.add(src);
      resolve();
      return;
    }

    const script = document.createElement("script");
    script.src = src;
    script.async = true;
    script.onload = () => {
      externalScriptsLoaded.add(src);
      resolve();
    };
    script.onerror = () => reject(new Error("Failed to load PDF library"));
    document.head.appendChild(script);
  });
}

async function downloadResumeAsPdf(node, fileName) {
  await loadExternalScript("https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js");
  await loadExternalScript("https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js");

  if (!window.html2canvas || !window.jspdf || !window.jspdf.jsPDF) {
    throw new Error("PDF tools are unavailable");
  }

  const canvas = await window.html2canvas(node, {
    scale: 2,
    useCORS: true,
    backgroundColor: "#ffffff"
  });

  const imageData = canvas.toDataURL("image/png");
  const { jsPDF } = window.jspdf;
  const pdf = new jsPDF("p", "mm", "a4");
  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const imageHeight = (canvas.height * pageWidth) / canvas.width;

  let heightLeft = imageHeight;
  let position = 0;

  pdf.addImage(imageData, "PNG", 0, position, pageWidth, imageHeight);
  heightLeft -= pageHeight;

  while (heightLeft > 0) {
    position = heightLeft - imageHeight;
    pdf.addPage();
    pdf.addImage(imageData, "PNG", 0, position, pageWidth, imageHeight);
    heightLeft -= pageHeight;
  }

  pdf.save(fileName);
}

async function api(path, options = {}) {
  const headers = {
    "Content-Type": "application/json",
    ...(options.headers || {})
  };

  const token = state.csrfToken || getCookie("csrf_token");
  if (token && ["POST", "PUT", "PATCH", "DELETE"].includes((options.method || "GET").toUpperCase())) {
    headers["x-csrf-token"] = token;
  }
  if (state.authToken) {
    headers.Authorization = `Bearer ${state.authToken}`;
  }

  let response;
  const requestOptions = {
    credentials: "include",
    ...options,
    headers
  };
  try {
    response = await fetch(`${state.apiBase}${path}`, requestOptions);
  } catch (_error) {
    if (!apiFallbackTried && state.apiBase.includes("localhost:3000")) {
      apiFallbackTried = true;
      state.apiBase = "http://127.0.0.1:3000";
      response = await fetch(`${state.apiBase}${path}`, requestOptions).catch(() => null);
      if (!response) {
        throw new Error("Cannot connect to backend. Open app at http://localhost:3000/index.html");
      }
    } else {
      throw new Error("Cannot connect to backend. Open app at http://localhost:3000/index.html");
    }
  }

  let data = null;
  try {
    data = await response.json();
  } catch (_error) {
    data = null;
  }

  if (!response.ok) {
    if (response.status === 404 && !state.apiBase) {
      throw new Error("API not found on this host. Open app at http://localhost:3000/index.html");
    }
    const message = data && data.message ? data.message : "Something went wrong";
    throw new Error(message);
  }

  return data;
}

function requireAuth(allowAdmin = true) {
  return api("/api/auth/me")
    .then((data) => {
      state.user = data.user;
      state.csrfToken = data.csrfToken || getCookie("csrf_token");
      if (data.token) {
        state.authToken = data.token;
        localStorage.setItem("auth_token", state.authToken);
      }

      if (!allowAdmin && data.user.role === "admin") {
        window.location.href = "admin.html";
      }

      const welcomeName = document.getElementById("welcomeName");
      if (welcomeName) {
        welcomeName.textContent = data.user.fullName;
      }

      const accountEmail = document.getElementById("accountEmail");
      if (accountEmail) {
        accountEmail.textContent = data.user.email;
      }

      return data.user;
    })
    .catch(() => {
      window.location.href = "index.html";
      return null;
    });
}

function initLogoutButton() {
  const logoutBtn = document.getElementById("logoutBtn");
  if (!logoutBtn) {
    return;
  }

  logoutBtn.addEventListener("click", async (event) => {
    event.preventDefault();
    try {
      await api("/api/auth/logout", { method: "POST" });
    } finally {
      state.authToken = "";
      localStorage.removeItem("auth_token");
      window.location.href = "index.html";
    }
  });
}

function initAuthForm(formId, endpoint) {
  const form = document.getElementById(formId);
  if (!form) {
    return;
  }

  const message = document.getElementById("authMessage");

  form.addEventListener("submit", async (event) => {
    event.preventDefault();

    const formData = new FormData(form);
    const payload = {};
    formData.forEach((value, key) => {
      payload[key] = String(value).trim();
    });

    setMessage(message, "Please wait...", "info");

    try {
      const data = await api(endpoint, {
        method: "POST",
        body: JSON.stringify(payload)
      });

      state.csrfToken = data.csrfToken || "";
      state.authToken = data.token || "";
      if (state.authToken) {
        localStorage.setItem("auth_token", state.authToken);
      }
      setMessage(message, "Success. Redirecting...", "success");
      window.location.href = data.user.role === "admin" ? "admin.html" : "dashboard.html";
    } catch (error) {
      setMessage(message, error.message, "error");
    }
  });
}

function initResetPasswordForm() {
  const form = document.getElementById("resetPasswordForm");
  if (!form) {
    return;
  }
  const message = document.getElementById("authMessage");

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const payload = {
      email: getFormValue(form, "email"),
      newPassword: getFormValue(form, "newPassword"),
      confirmNewPassword: getFormValue(form, "confirmNewPassword")
    };

    if (payload.newPassword.length < 8) {
      setMessage(message, "New password must be at least 8 characters.", "error");
      return;
    }
    if (payload.newPassword !== payload.confirmNewPassword) {
      setMessage(message, "Passwords do not match.", "error");
      return;
    }

    setMessage(message, "Updating password...", "info");
    try {
      const data = await api("/api/auth/reset-password", {
        method: "POST",
        body: JSON.stringify(payload)
      });
      setMessage(message, data.message || "Password updated. Redirecting...", "success");
      setTimeout(() => {
        window.location.href = "index.html";
      }, 1000);
    } catch (error) {
      setMessage(message, error.message, "error");
    }
  });
}

function initLoginPasswordToggle() {
  const input = document.getElementById("loginPassword");
  const toggle = document.getElementById("toggleLoginPassword");
  if (!input || !toggle) {
    return;
  }

  toggle.addEventListener("click", () => {
    const isHidden = input.type === "password";
    input.type = isHidden ? "text" : "password";
    toggle.setAttribute("aria-label", isHidden ? "Hide password" : "Show password");
    toggle.textContent = isHidden ? "🙈" : "👁️";
  });
}

function validateProfileField(field) {
  const value = field.value.trim();
  let message = "";
  const requiredNames = new Set(["phone", "location", "bio", "degree", "college", "skills"]);

  if (requiredNames.has(field.name) && !value) {
    message = "This field is required";
  }

  if (!message && field.name === "phone" && value && !/^\+?[0-9\-\s]{7,15}$/.test(value)) {
    message = "Enter a valid phone number";
  }

  if (!message && field.name === "linkedin_url" && value && !/^https:\/\/(www\.)?linkedin\.com\/.+/i.test(value)) {
    message = "Use a valid LinkedIn URL";
  }

  if (!message && field.name === "bio" && value.length > 300) {
    message = "Bio should be within 300 characters";
  }

  const errorEl = document.querySelector(`[data-error-for="${field.name}"]`);
  if (errorEl) {
    errorEl.textContent = message;
  }

  field.setAttribute("aria-invalid", message ? "true" : "false");
  return !message;
}

function bindFieldValidation(form) {
  const fields = form.querySelectorAll("input, textarea, select");
  fields.forEach((field) => {
    field.addEventListener("input", () => {
      validateProfileField(field);
      state.dirty = true;
      scheduleAutosave(form);
      updateCompletionUI(form);
    });

    field.addEventListener("change", () => {
      validateProfileField(field);
      state.dirty = true;
      scheduleAutosave(form);
      updateCompletionUI(form);
    });
  });
}

function getProfilePayload(form) {
  const formData = new FormData(form);
  const payload = {};
  formData.forEach((value, key) => {
    payload[key] = String(value).trim();
  });

  const photo = document.getElementById("profilePreview");
  if (photo && photo.src && photo.src.startsWith("data:image")) {
    payload.photo_data_url = photo.src;
  }

  return payload;
}

function renderSectionCompletion(items) {
  const list = document.getElementById("sectionCompletion");
  if (!list) {
    return;
  }

  list.innerHTML = "";
  items.forEach((item) => {
    const li = document.createElement("li");
    li.innerHTML = `<span>${item.name}</span><strong>${item.percent}%</strong>`;
    list.appendChild(li);
  });
}

function renderChecklist(items) {
  const list = document.getElementById("nextActions");
  if (!list) {
    return;
  }

  list.innerHTML = "";
  if (!items.length) {
    const done = document.createElement("li");
    done.textContent = "Great work. Profile is fully optimized.";
    list.appendChild(done);
    return;
  }

  items.forEach((item) => {
    const li = document.createElement("li");
    if (item.detail) {
      li.innerHTML = `<strong>${escapeHtml(item.title)}</strong><span>${escapeHtml(item.detail)}</span>`;
    } else {
      li.textContent = `${item.label} (${item.priority} pts)`;
    }
    list.appendChild(li);
  });
}

function renderFreshness(freshness) {
  const summary = document.getElementById("freshnessSummary");
  const list = document.getElementById("freshnessList");
  if (!summary || !list || !freshness) {
    return;
  }

  summary.textContent = `${freshness.score}/100 - ${freshness.status}`;
  list.innerHTML = "";

  (freshness.sections || []).forEach((section) => {
    const li = document.createElement("li");
    const ageText =
      typeof section.daysSinceUpdate === "number"
        ? `${section.daysSinceUpdate} day${section.daysSinceUpdate === 1 ? "" : "s"} ago`
        : "No updates yet";
    li.innerHTML = `
      <strong>${escapeHtml(section.label)}</strong>
      <span>${escapeHtml(section.status)} · ${escapeHtml(ageText)}</span>
    `;
    list.appendChild(li);
  });
}

function renderConsistency(checks) {
  const list = document.getElementById("consistencyList");
  if (!list) {
    return;
  }

  list.innerHTML = "";
  (checks || []).forEach((check) => {
    const li = document.createElement("li");
    li.innerHTML = `
      <strong>${escapeHtml(check.title)}</strong>
      <span>${escapeHtml(check.detail)}</span>
    `;
    list.appendChild(li);
  });
}

function renderCoverage(counts) {
  const list = document.getElementById("coverageList");
  if (!list || !counts) {
    return;
  }

  const labels = {
    experience: "Experience entries",
    projects: "Projects",
    certifications: "Certifications",
    achievements: "Achievements",
    resume: "Resume ready"
  };

  list.innerHTML = "";
  Object.entries(labels).forEach(([key, label]) => {
    const li = document.createElement("li");
    const value = key === "resume" ? (counts[key] ? "Yes" : "No") : String(counts[key] || 0);
    li.innerHTML = `<strong>${escapeHtml(label)}</strong><span>${escapeHtml(value)}</span>`;
    list.appendChild(li);
  });
}

function renderDashboardResumePreview(resume) {
  const wrap = document.getElementById("dashboardResumePreview");
  if (!wrap) {
    return;
  }

  if (!resume) {
    wrap.className = "resume-card-empty";
    wrap.textContent = "No resume data available yet.";
    return;
  }

  const readiness = resume.isReady ? "Ready" : "Draft";
  const missing = (resume.missingSections || []).length
    ? resume.missingSections.join(", ")
    : "None";
  wrap.className = "resume-card";
  wrap.innerHTML = `
    <h4>${escapeHtml(resume.fullName || "Your Resume")} (${escapeHtml(readiness)})</h4>
    <p><strong>Role:</strong> ${escapeHtml(resume.targetRole || "Professional Candidate")}</p>
    <p><strong>Skills:</strong> ${escapeHtml((resume.skills || []).slice(0, 8).join(", ") || "Not added")}</p>
    <p><strong>Experience:</strong> ${escapeHtml(String((resume.experiences || []).length))} entries</p>
    <p><strong>Projects:</strong> ${escapeHtml(String((resume.projects || []).length))} entries</p>
    <p><strong>Missing Sections:</strong> ${escapeHtml(missing)}</p>
  `;
}

function deriveRoleSuggestionsFromSkills(skillsValue) {
  const skills = String(skillsValue || "")
    .split(",")
    .map((skill) => skill.trim().toLowerCase())
    .filter(Boolean);

  const hasSkill = (expected) => skills.some((item) => item === expected || item.includes(expected));
  const hasAllSkills = (requiredSkills) => requiredSkills.every((skill) => hasSkill(skill));

  const rules = [
    {
      title: "Software Developer",
      requiredSkills: ["java", "mysql"],
      detail:
        "You have Java and MySQL skills, so you can apply for software developer roles focused on application development and database-backed systems."
    },
    {
      title: "Frontend Developer",
      requiredSkills: ["html", "css", "react"],
      detail:
        "You have HTML, CSS, and React skills, so you can apply for frontend developer roles focused on responsive user interfaces."
    },
    {
      title: "Backend Developer",
      requiredSkills: ["node", "express", "sql"],
      detail:
        "You have Node.js, Express, and SQL skills, so you can apply for backend developer roles focused on APIs and server logic."
    },
    {
      title: "Support Engineer",
      requiredSkills: ["sql", "troubleshooting"],
      detail:
        "You have SQL and troubleshooting skills, so you can apply for support engineer roles focused on debugging and issue resolution."
    },
    {
      title: "QA Engineer",
      requiredSkills: ["testing", "selenium"],
      detail:
        "You have testing and Selenium skills, so you can apply for QA engineer roles focused on manual and automation testing."
    },
    {
      title: "Data Analyst",
      requiredSkills: ["sql", "excel"],
      detail:
        "You have SQL and Excel skills, so you can apply for data analyst roles focused on reporting and business insights."
    }
  ];

  return rules
    .filter((rule) => hasAllSkills(rule.requiredSkills))
    .map((rule) => ({
      title: rule.title,
      detail: `${rule.detail} Matched skills: ${rule.requiredSkills.join(", ")}.`
    }));
}

function deriveIndustrySuggestionsFromSkills(skillsValue) {
  const skills = String(skillsValue || "")
    .split(",")
    .map((skill) => skill.trim().toLowerCase())
    .filter(Boolean);

  const hasSkill = (expected) => skills.some((item) => item === expected || item.includes(expected));
  const hasAnySkill = (values) => values.some((value) => hasSkill(value));

  const industries = [];
  if (hasAnySkill(["java", "javascript", "node", "react", "python"])) {
    industries.push({
      name: "Software Product",
      detail: "Your core programming skills align with product engineering teams."
    });
  }
  if (hasAnySkill(["support", "troubleshooting", "sql", "linux", "networking"])) {
    industries.push({
      name: "IT Services & Support",
      detail: "Your skill profile aligns with support and operations environments."
    });
  }
  if (hasAnySkill(["sql", "excel", "tableau", "power bi", "analytics"])) {
    industries.push({
      name: "Data & Analytics",
      detail: "Your skill profile fits analytics and reporting focused teams."
    });
  }
  if (hasAnySkill(["aws", "azure", "gcp", "docker", "kubernetes", "devops"])) {
    industries.push({
      name: "Cloud & DevOps",
      detail: "Your skills align with cloud engineering and infrastructure teams."
    });
  }
  return industries.slice(0, 4);
}

function renderRoleSuggestions(items) {
  const list = document.getElementById("roleSuggestionsList");
  if (!list) {
    return;
  }

  list.innerHTML = "";
  if (!(items || []).length) {
    const li = document.createElement("li");
    li.innerHTML = `
      <strong>No role suggestions yet</strong>
      <span>Add skills like Java, SQL, HTML, CSS, or troubleshooting to get role matches.</span>
    `;
    list.appendChild(li);
    return;
  }

  items.forEach((item) => {
    const li = document.createElement("li");
    li.innerHTML = `
      <strong>${escapeHtml(item.title)}</strong>
      <span>${escapeHtml(item.detail)}</span>
    `;
    list.appendChild(li);
  });
}

function renderIndustrySuggestions(items) {
  const list = document.getElementById("industrySuggestionsList");
  if (!list) {
    return;
  }

  list.innerHTML = "";
  if (!(items || []).length) {
    const li = document.createElement("li");
    li.innerHTML = `
      <strong>No industry suggestions yet</strong>
      <span>Add more profile details and skills to unlock industry recommendations.</span>
    `;
    list.appendChild(li);
    return;
  }

  items.forEach((item) => {
    const li = document.createElement("li");
    li.innerHTML = `
      <strong>${escapeHtml(item.name)}</strong>
      <span>${escapeHtml(item.detail)}</span>
    `;
    list.appendChild(li);
  });
}

function renderProfileFeedback(items) {
  const list = document.getElementById("profileFeedbackList");
  if (!list) {
    return;
  }

  list.innerHTML = "";
  if (!(items || []).length) {
    list.innerHTML = "<p class=\"form-message\">No feedback submitted yet.</p>";
    return;
  }

  items.forEach((item) => {
    const card = document.createElement("article");
    card.className = "generic-item";
    card.innerHTML = `
      <div class="generic-item-head">
        <h4>${escapeHtml(item.reviewer_name)} (${escapeHtml(item.reviewer_role)})</h4>
        <strong>${escapeHtml(String(item.rating))}/5</strong>
      </div>
      <p>${escapeHtml(item.comment)}</p>
      <small>${escapeHtml(item.created_at)}</small>
    `;
    list.appendChild(card);
  });
}

function renderInsights(insights, metrics, profile) {
  const fallbackRoleSuggestions = deriveRoleSuggestionsFromSkills(profile?.skills || "");
  const fallbackIndustrySuggestions = deriveIndustrySuggestionsFromSkills(profile?.skills || "");
  if (!insights) {
    renderChecklist(metrics?.checklist || []);
    renderRoleSuggestions(fallbackRoleSuggestions);
    renderIndustrySuggestions(fallbackIndustrySuggestions);
    return;
  }

  renderChecklist(insights.nextBestActions || metrics?.checklist || []);
  const roleSuggestions =
    (insights.careerRecommendations?.roles || []).length
      ? insights.careerRecommendations.roles
      : (insights.roleSuggestions || []).length
        ? insights.roleSuggestions
        : fallbackRoleSuggestions;
  const industrySuggestions =
    (insights.careerRecommendations?.industries || []).length
      ? insights.careerRecommendations.industries
      : fallbackIndustrySuggestions;
  renderRoleSuggestions(roleSuggestions);
  renderIndustrySuggestions(industrySuggestions);
  renderFreshness(insights.freshness);
  renderConsistency(insights.consistencyChecks);
  renderCoverage(insights.counts);
}

function updateCompletionUI(_form, metrics) {
  const bar = document.getElementById("profileProgressBar");
  const percentText = document.getElementById("profilePercentText");
  if (!bar || !percentText || !metrics) {
    return;
  }

  bar.style.width = `${metrics.score}%`;
  percentText.textContent = `${metrics.score}% Complete (${metrics.status})`;

  if (metrics.score <= 30) {
    bar.style.background = "linear-gradient(90deg, #cc4454, #ef7180)";
  } else if (metrics.score <= 70) {
    bar.style.background = "linear-gradient(90deg, #c89a3d, #e3ba64)";
  } else {
    bar.style.background = "linear-gradient(90deg, #1f9d62, #3ec480)";
  }

  renderSectionCompletion(metrics.sectionCompletion || []);
}

async function saveProfile(form, mode = "manual") {
  if (state.saving) {
    return;
  }

  const status = document.getElementById("saveStatus");
  const payload = getProfilePayload(form);

  const fields = form.querySelectorAll("input, textarea, select");
  let valid = true;
  fields.forEach((field) => {
    if (!validateProfileField(field)) {
      valid = false;
    }
  });

  if (!valid) {
    setMessage(status, "Please fix validation errors before saving.", "error");
    return;
  }

  try {
    state.saving = true;
    setMessage(status, mode === "auto" ? "Autosaving..." : "Saving...", "info");
    const data = await api("/api/profile", {
      method: "PUT",
      body: JSON.stringify(payload)
    });

    state.dirty = false;
    setMessage(status, mode === "auto" ? "All changes autosaved" : "Profile saved", "success");
    updateCompletionUI(form, data.metrics);
    renderInsights(data.insights, data.metrics, data.profile || payload);
    if (document.getElementById("dashboardResumePreview")) {
      const resumeData = await api("/api/resume");
      renderDashboardResumePreview(resumeData.resume);
    }
  } catch (error) {
    setMessage(status, error.message, "error");
  } finally {
    state.saving = false;
  }
}

function scheduleAutosave(form) {
  clearTimeout(state.saveTimeout);
  state.saveTimeout = setTimeout(() => {
    saveProfile(form, "auto");
  }, 900);
}

function fillProfileForm(form, profile) {
  Object.entries(profile).forEach(([key, value]) => {
    const field = form.querySelector(`[name="${key}"]`);
    if (!field) {
      return;
    }
    field.value = value || "";
  });

  const photo = document.getElementById("profilePreview");
  if (photo && profile.photo_data_url) {
    photo.src = profile.photo_data_url;
  }

  const quickProfileName = document.getElementById("quickProfileName");
  if (quickProfileName) {
    const firstName = String(profile.first_name || "").trim();
    const lastName = String(profile.last_name || "").trim();
    const fullName = `${firstName} ${lastName}`.trim();
    quickProfileName.textContent = fullName || (state.user && state.user.fullName) || "User";
  }
}

function setupPhotoPreview(profileForm) {
  const photoInput = document.getElementById("photoInput");
  const profilePreview = document.getElementById("profilePreview");
  if (!photoInput || !profilePreview || !profileForm) {
    return;
  }

  photoInput.addEventListener("change", function () {
    const file = this.files && this.files[0];
    if (!file) {
      return;
    }

    if (file.size > 250 * 1024) {
      alert("Image must be <= 250KB");
      this.value = "";
      return;
    }

    const reader = new FileReader();
    reader.onload = function (event) {
      profilePreview.src = event.target.result;
      state.dirty = true;
      scheduleAutosave(profileForm);
    };
    reader.readAsDataURL(file);
  });
}

function setupUnsavedWarning() {
  window.addEventListener("beforeunload", (event) => {
    if (!state.dirty || state.saving) {
      return;
    }
    event.preventDefault();
    event.returnValue = "";
  });
}

function setCurrentDate() {
  const dateElement = document.getElementById("currentDate");
  if (!dateElement) {
    return;
  }

  const now = new Date();
  dateElement.textContent = now.toLocaleDateString("en-US", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric"
  });
}

function setupActiveSidebarLink() {
  const links = document.querySelectorAll(".sidebar a");
  if (!links.length) {
    return;
  }

  const currentPage = window.location.pathname.split("/").pop() || "index.html";
  links.forEach((link) => {
    if (link.getAttribute("href") === currentPage) {
      link.classList.add("active");
    }
  });
}

async function initDashboardPage() {
  await requireAuth(false);

  const form = document.getElementById("dashboardProfileForm");
  if (form) {
    const [profileData, resumeData] = await Promise.all([api("/api/profile"), api("/api/resume")]);
    fillProfileForm(form, profileData.profile);
    updateCompletionUI(form, profileData.metrics);
    renderInsights(profileData.insights, profileData.metrics, profileData.profile);
    renderDashboardResumePreview(resumeData.resume);

    const saveBtn = document.getElementById("saveDashboardProfile");
    if (saveBtn) {
      saveBtn.addEventListener("click", () => saveProfile(form, "manual"));
    }

    bindFieldValidation(form);
    setupPhotoPreview(form);
    setupUnsavedWarning();
  }

  setCurrentDate();
}

async function initProfilePage() {
  await requireAuth(false);

  const form = document.getElementById("detailedProfileForm");
  if (!form) {
    return;
  }

  const [profileData, feedbackData] = await Promise.all([api("/api/profile"), api("/api/resume/feedback")]);
  fillProfileForm(form, profileData.profile);
  updateCompletionUI(form, profileData.metrics);
  renderInsights(profileData.insights, profileData.metrics, profileData.profile);
  renderProfileFeedback(feedbackData.feedback || []);

  const saveBtns = document.querySelectorAll("[data-save-profile]");
  saveBtns.forEach((btn) => {
    btn.addEventListener("click", () => saveProfile(form, "manual"));
  });

  bindFieldValidation(form);
  setupPhotoPreview(form);
  setupUnsavedWarning();
}

function renderAdminRows(rows) {
  const tbody = document.getElementById("adminRows");
  if (!tbody) {
    return;
  }

  tbody.innerHTML = "";
  rows.forEach((row) => {
    const tr = document.createElement("tr");
    const statusClass = row.status.toLowerCase() === "medium" ? "intermediate" : row.status.toLowerCase();
    tr.innerHTML = `
      <td>${row.fullName}</td>
      <td>${row.email}</td>
      <td>${escapeHtml(row.skillsPreview || "No skills added")}</td>
      <td>${Number(row.experienceCount || 0)}</td>
      <td><span class="status-pill ${statusClass}">${row.status}</span></td>
      <td><button type="button" class="edit-btn" data-view-resume="${row.id}">View Resume</button></td>
    `;
    tbody.appendChild(tr);
  });
}

function buildResumePreviewHtml(resume) {
  const experienceMarkup = (resume.experiences || [])
    .map(
      (item) => `
        <div style="margin-bottom:10px;">
          <strong>${escapeHtml(item.role)} - ${escapeHtml(item.company)}</strong><br>
          <small>${escapeHtml(item.start_date)} to ${escapeHtml(item.is_current ? "Present" : item.end_date || "")}</small>
          <p>${escapeHtml(item.description || "")}</p>
        </div>
      `
    )
    .join("");

  const projectMarkup = (resume.projects || [])
    .map(
      (item) => `
        <div style="margin-bottom:10px;">
          <strong>${escapeHtml(item.title)}</strong><br>
          <small>${escapeHtml(item.tech_stack || "")}</small>
          <p>${escapeHtml(item.impact || "")}</p>
        </div>
      `
    )
    .join("");

  const certificationMarkup = (resume.certifications || [])
    .map((item) => `<li>${escapeHtml(item.name)} - ${escapeHtml(item.issuer)} (${escapeHtml(item.completion_date)})</li>`)
    .join("");

  const achievementMarkup = (resume.achievements || [])
    .map((item) => `<li>${escapeHtml(item.title)}${item.category ? ` - ${escapeHtml(item.category)}` : ""}</li>`)
    .join("");

  return `
    <div style="font-family:Arial,sans-serif;max-width:900px;margin:20px auto;padding:20px;border:1px solid #ddd;background:#fff;">
      <h1 style="margin:0 0 4px;">${escapeHtml(resume.fullName || "User")}</h1>
      <p style="margin:0 0 16px;color:#555;">${escapeHtml(resume.email || "")}${resume.phone ? ` | ${escapeHtml(resume.phone)}` : ""}${resume.location ? ` | ${escapeHtml(resume.location)}` : ""}</p>
      <h3>Summary</h3>
      <p>${escapeHtml(resume.summary || "No summary available.")}</p>
      <h3>Skills</h3>
      <p>${escapeHtml((resume.skills || []).join(", ") || "No skills added")}</p>
      <h3>Experience</h3>
      ${experienceMarkup || "<p>No experience added.</p>"}
      <h3>Projects</h3>
      ${projectMarkup || "<p>No projects added.</p>"}
      <h3>Certifications</h3>
      ${certificationMarkup ? `<ul>${certificationMarkup}</ul>` : "<p>No certifications added.</p>"}
      <h3>Achievements</h3>
      ${achievementMarkup ? `<ul>${achievementMarkup}</ul>` : "<p>No achievements added.</p>"}
    </div>
  `;
}

async function openAdminResumePreview(userId) {
  const data = await api(`/api/admin/users/${userId}/resume`);
  const viewer = document.getElementById("hrResumeViewer");
  const hint = document.getElementById("hrResumeHint");
  const downloadBtn = document.getElementById("downloadHrResumeBtn");
  if (!viewer) {
    return;
  }
  viewer.className = "resume-card";
  viewer.innerHTML = buildResumePreviewHtml(data.resume);
  const baseName = String(data.resume?.fullName || "resume").trim().replace(/[^\w\s-]/g, "").replace(/\s+/g, "-");
  viewer.dataset.resumeFileName = `${baseName || "resume"}-resume.pdf`;
  if (downloadBtn) {
    downloadBtn.disabled = false;
  }
  if (hint) {
    hint.textContent = `Resume loaded for ${data.resume?.fullName || "selected user"}.`;
  }
  viewer.scrollIntoView({ behavior: "smooth", block: "start" });
}

async function loadHrResumeForUser(userId) {
  const viewerMessage = document.getElementById("hrResumeViewerMessage");
  const downloadBtn = document.getElementById("downloadHrResumeBtn");
  if (!userId) {
    setMessage(viewerMessage, "Select a user first.", "error");
    if (downloadBtn) {
      downloadBtn.disabled = true;
    }
    return;
  }
  try {
    await openAdminResumePreview(userId);
    setMessage(viewerMessage, "Resume loaded.", "success");
  } catch (error) {
    setMessage(viewerMessage, error.message || "Unable to load resume", "error");
    if (downloadBtn) {
      downloadBtn.disabled = true;
    }
  }
}

function renderTrendBars(trend) {
  const wrap = document.getElementById("trendBars");
  if (!wrap) {
    return;
  }

  wrap.innerHTML = "";
  trend.forEach((point) => {
    const item = document.createElement("div");
    item.className = "trend-item";
    item.innerHTML = `
      <label>${point.date}</label>
      <div class="trend-track"><span style="width:${point.avgScore}%"></span></div>
      <strong>${point.avgScore}%</strong>
    `;
    wrap.appendChild(item);
  });
}

async function loadAdminUsers() {
  const search = document.getElementById("adminSearch")?.value?.trim() || "";
  const strength = document.getElementById("adminStrength")?.value || "";
  const params = new URLSearchParams({ search, strength });
  const data = await api(`/api/admin/users?${params.toString()}`);
  let users = (data.users || []).filter((row) => row.role !== "admin");
  if (strength) {
    users = users.filter((row) => row.status && row.status.toLowerCase() === strength.toLowerCase());
  }
  renderAdminRows(users);
  return users;
}

async function loadAdminStats() {
  const data = await api("/api/admin/stats");

  const totalUsers = document.getElementById("totalUsers");
  const avgScore = document.getElementById("avgScore");
  const weakCount = document.getElementById("weakCount");
  const midCount = document.getElementById("midCount");
  const strongCount = document.getElementById("strongCount");
  const readyResumes = document.getElementById("readyResumes");
  const draftResumes = document.getElementById("draftResumes");

  if (totalUsers) totalUsers.textContent = String(data.totalUsers);
  if (avgScore) avgScore.textContent = `${data.avgScore}%`;
  if (weakCount) weakCount.textContent = String(data.buckets.Weak || 0);
  if (midCount) midCount.textContent = String(data.buckets.Medium || data.buckets.Intermediate || 0);
  if (strongCount) strongCount.textContent = String(data.buckets.Strong || 0);
  if (readyResumes) readyResumes.textContent = String(data.resumeAvailability?.ready || 0);
  if (draftResumes) draftResumes.textContent = String(data.resumeAvailability?.draft || 0);

}

function fillFeedbackUserSelect(users) {
  const select = document.getElementById("feedbackUserId");
  if (!select) {
    return;
  }
  select.innerHTML = "";
  (users || []).forEach((user) => {
    const option = document.createElement("option");
    option.value = String(user.id);
    option.textContent = `${user.fullName} (${user.email})`;
    select.appendChild(option);
  });
}

function fillHrResumeUserSelect(users) {
  const select = document.getElementById("hrResumeUserSelect");
  if (!select) {
    return;
  }
  select.innerHTML = "";
  (users || []).forEach((user) => {
    const option = document.createElement("option");
    option.value = String(user.id);
    option.textContent = `${user.fullName} (${user.email})`;
    select.appendChild(option);
  });
}

async function initAdminPage() {
  const user = await requireAuth(true);
  if (!user) {
    return;
  }

  if (user.role !== "admin") {
    window.location.href = "dashboard.html";
    return;
  }

  const users = await loadAdminUsers();
  fillFeedbackUserSelect(users);
  fillHrResumeUserSelect(users);
  await loadAdminStats();

  ["adminSearch", "adminStrength"].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener("input", () => {
      loadAdminUsers()
        .then((list) => {
          fillFeedbackUserSelect(list);
          fillHrResumeUserSelect(list);
        })
        .catch(console.error);
    });
    el.addEventListener("change", () => {
      loadAdminUsers()
        .then((list) => {
          fillFeedbackUserSelect(list);
          fillHrResumeUserSelect(list);
        })
        .catch(console.error);
    });
  });

  const exportBtn = document.getElementById("downloadCsv");
  if (exportBtn) {
    exportBtn.addEventListener("click", async () => {
      const resp = await fetch(`${state.apiBase}/api/admin/export.csv`, {
        credentials: "include",
        headers: {
          "x-csrf-token": state.csrfToken || getCookie("csrf_token"),
          ...(state.authToken ? { Authorization: `Bearer ${state.authToken}` } : {})
        }
      });
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "profile-report.csv";
      a.click();
      URL.revokeObjectURL(url);
    });
  }

  const feedbackForm = document.getElementById("adminFeedbackForm");
  const feedbackMessage = document.getElementById("adminFeedbackMessage");
  if (feedbackForm && feedbackMessage) {
    feedbackForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const payload = {
        user_id: Number(getFormValue(feedbackForm, "user_id")),
        reviewer_name: getFormValue(feedbackForm, "reviewer_name"),
        reviewer_role: getFormValue(feedbackForm, "reviewer_role"),
        rating: Number(getFormValue(feedbackForm, "rating")),
        comment: getFormValue(feedbackForm, "comment")
      };

      if (!payload.user_id || !payload.reviewer_name || !payload.comment || !payload.rating) {
        setMessage(feedbackMessage, "Please fill all feedback fields.", "error");
        return;
      }

      try {
        await api("/api/resume/feedback", {
          method: "POST",
          body: JSON.stringify(payload)
        });
        setMessage(feedbackMessage, "Feedback submitted.", "success");
        feedbackForm.reset();
      } catch (error) {
        setMessage(feedbackMessage, error.message, "error");
      }
    });
  }

  const adminRows = document.getElementById("adminRows");
  if (adminRows) {
    adminRows.addEventListener("click", (event) => {
      const target = event.target.closest("[data-view-resume]");
      if (!target) {
        return;
      }
      const userId = Number(target.getAttribute("data-view-resume"));
      if (!userId) {
        return;
      }
      const hrResumeUserSelect = document.getElementById("hrResumeUserSelect");
      if (hrResumeUserSelect) {
        hrResumeUserSelect.value = String(userId);
      }
      loadHrResumeForUser(userId);
    });
  }

  const loadHrResumeBtn = document.getElementById("loadHrResumeBtn");
  const hrResumeUserSelect = document.getElementById("hrResumeUserSelect");
  const downloadHrResumeBtn = document.getElementById("downloadHrResumeBtn");
  if (loadHrResumeBtn && hrResumeUserSelect) {
    loadHrResumeBtn.addEventListener("click", () => {
      const userId = Number(hrResumeUserSelect.value);
      loadHrResumeForUser(userId);
    });
  }
  if (downloadHrResumeBtn) {
    downloadHrResumeBtn.addEventListener("click", async () => {
      const viewer = document.getElementById("hrResumeViewer");
      const viewerMessage = document.getElementById("hrResumeViewerMessage");
      if (!viewer || viewer.classList.contains("resume-card-empty")) {
        setMessage(viewerMessage, "Load a resume first, then download.", "error");
        return;
      }
      try {
        const fileName = viewer.dataset.resumeFileName || "resume.pdf";
        await downloadResumeAsPdf(viewer, fileName);
        setMessage(viewerMessage, "Resume downloaded as PDF.", "success");
      } catch (_error) {
        setMessage(viewerMessage, "Could not download resume PDF.", "error");
      }
    });
  }
}

function renderExperienceList(items) {
  const list = document.getElementById("experienceList");
  if (!list) {
    return;
  }

  list.innerHTML = "";
  if (!items.length) {
    list.innerHTML = "<p class=\"form-message\">No experience added yet.</p>";
    return;
  }

  items.forEach((item) => {
    const card = document.createElement("article");
    card.className = "experience-item";
    const duration = item.is_current
      ? `${item.start_date} - Present`
      : `${item.start_date} - ${item.end_date || "N/A"}`;

    card.innerHTML = `
      <div class="experience-item-head">
        <div>
          <h4>${escapeHtml(item.role)}</h4>
          <p>${escapeHtml(item.company)}</p>
          <small>${escapeHtml(duration)}</small>
        </div>
        <button type="button" class="danger-btn" data-delete-experience="${item.id}">Delete</button>
      </div>
      <p>${escapeHtml(item.description || "No description provided.")}</p>
    `;
    list.appendChild(card);
  });
}

async function loadExperienceList() {
  const data = await api("/api/experience");
  renderExperienceList(data.experiences || []);
}

async function initExperiencePage() {
  await requireAuth(false);

  const form = document.getElementById("experienceForm");
  const message = document.getElementById("experienceMessage");
  const currentCheckbox = document.getElementById("expCurrent");
  const endDateInput = document.getElementById("expEndDate");
  const listWrap = document.getElementById("experienceList");

  if (!form || !message || !currentCheckbox || !endDateInput || !listWrap) {
    return;
  }

  const toggleEndDate = () => {
    if (currentCheckbox.checked) {
      endDateInput.value = "";
      endDateInput.disabled = true;
    } else {
      endDateInput.disabled = false;
    }
  };

  currentCheckbox.addEventListener("change", toggleEndDate);
  toggleEndDate();

  form.addEventListener("submit", async (event) => {
    event.preventDefault();

    const payload = {
      role: getFormValue(form, "role"),
      company: getFormValue(form, "company"),
      start_date: getFormValue(form, "start_date"),
      end_date: getFormValue(form, "end_date"),
      is_current: getFormChecked(form, "is_current"),
      description: getFormValue(form, "description")
    };

    if (!payload.role || !payload.company || !payload.start_date) {
      setMessage(message, "Role, company, and start date are required.", "error");
      return;
    }
    if (!payload.is_current && !payload.end_date) {
      setMessage(message, "End date is required unless this is your current role.", "error");
      return;
    }

    try {
      setMessage(message, "Saving experience...", "info");
      await api("/api/experience", {
        method: "POST",
        body: JSON.stringify(payload)
      });
      form.reset();
      toggleEndDate();
      setMessage(message, "Experience added successfully.", "success");
      await loadExperienceList();
    } catch (error) {
      setMessage(message, error.message, "error");
    }
  });

  listWrap.addEventListener("click", async (event) => {
    const target = event.target.closest("[data-delete-experience]");
    if (!target) {
      return;
    }

    const id = target.getAttribute("data-delete-experience");
    if (!id) {
      return;
    }

    try {
      await api(`/api/experience/${id}`, { method: "DELETE" });
      await loadExperienceList();
      setMessage(message, "Experience removed.", "success");
    } catch (error) {
      setMessage(message, error.message, "error");
    }
  });

  await loadExperienceList();
}

function renderGenericList(listId, items, templateFn, emptyText = "No records found.") {
  const list = document.getElementById(listId);
  if (!list) {
    return;
  }
  list.innerHTML = "";
  if (!items.length) {
    list.innerHTML = `<p class="form-message">${escapeHtml(emptyText)}</p>`;
    return;
  }
  items.forEach((item) => {
    const card = document.createElement("article");
    card.className = "generic-item";
    card.innerHTML = templateFn(item);
    list.appendChild(card);
  });
}

async function initProjectsPage() {
  await requireAuth(false);
  const form = document.getElementById("projectsForm");
  const message = document.getElementById("projectsMessage");
  const listWrap = document.getElementById("projectsList");
  if (!form || !message || !listWrap) {
    return;
  }

  const load = async () => {
    const data = await api("/api/projects");
    renderGenericList(
      "projectsList",
      data.projects || [],
      (item) => `
        <div class="generic-item-head">
          <h4>${escapeHtml(item.title)}</h4>
          <button type="button" class="danger-btn" data-delete-project="${item.id}">Delete</button>
        </div>
        <p><strong>Tech:</strong> ${escapeHtml(item.tech_stack)}</p>
        <p>${escapeHtml(item.impact || "No impact summary.")}</p>
        <div class="inline-links">
          ${item.github_url ? `<a href="${escapeHtml(item.github_url)}" target="_blank" rel="noopener">GitHub</a>` : ""}
          ${item.demo_url ? `<a href="${escapeHtml(item.demo_url)}" target="_blank" rel="noopener">Demo</a>` : ""}
        </div>
      `,
      "No projects added yet."
    );
  };

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const payload = {
      title: getFormValue(form, "title"),
      tech_stack: getFormValue(form, "tech_stack"),
      github_url: getFormValue(form, "github_url"),
      demo_url: getFormValue(form, "demo_url"),
      impact: getFormValue(form, "impact")
    };
    if (!payload.title || !payload.tech_stack) {
      setMessage(message, "Project title and tech stack are required.", "error");
      return;
    }
    try {
      await api("/api/projects", { method: "POST", body: JSON.stringify(payload) });
      form.reset();
      setMessage(message, "Project saved.", "success");
      await load();
    } catch (error) {
      setMessage(message, error.message, "error");
    }
  });

  listWrap.addEventListener("click", async (event) => {
    const target = event.target.closest("[data-delete-project]");
    if (!target) return;
    const id = target.getAttribute("data-delete-project");
    try {
      await api(`/api/projects/${id}`, { method: "DELETE" });
      setMessage(message, "Project removed.", "success");
      await load();
    } catch (error) {
      setMessage(message, error.message, "error");
    }
  });

  await load();
}

async function initCertificationsPage() {
  await requireAuth(false);
  const form = document.getElementById("certificationsForm");
  const message = document.getElementById("certificationsMessage");
  const listWrap = document.getElementById("certificationsList");
  if (!form || !message || !listWrap) {
    return;
  }

  const load = async () => {
    const data = await api("/api/certifications");
    renderGenericList(
      "certificationsList",
      data.certifications || [],
      (item) => `
        <div class="generic-item-head">
          <h4>${escapeHtml(item.name)}</h4>
          <button type="button" class="danger-btn" data-delete-certification="${item.id}">Delete</button>
        </div>
        <p><strong>Issuer:</strong> ${escapeHtml(item.issuer)}</p>
        <p><strong>Completed:</strong> ${escapeHtml(item.completion_date)}</p>
      `,
      "No certifications added yet."
    );
  };

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const payload = {
      name: getFormValue(form, "name"),
      issuer: getFormValue(form, "issuer"),
      completion_date: getFormValue(form, "completion_date")
    };
    if (!payload.name || !payload.issuer || !payload.completion_date) {
      setMessage(message, "All fields are required.", "error");
      return;
    }
    try {
      await api("/api/certifications", { method: "POST", body: JSON.stringify(payload) });
      form.reset();
      setMessage(message, "Certification saved.", "success");
      await load();
    } catch (error) {
      setMessage(message, error.message, "error");
    }
  });

  listWrap.addEventListener("click", async (event) => {
    const target = event.target.closest("[data-delete-certification]");
    if (!target) return;
    const id = target.getAttribute("data-delete-certification");
    try {
      await api(`/api/certifications/${id}`, { method: "DELETE" });
      setMessage(message, "Certification removed.", "success");
      await load();
    } catch (error) {
      setMessage(message, error.message, "error");
    }
  });

  await load();
}

async function initAchievementsPage() {
  await requireAuth(false);
  const form = document.getElementById("achievementsForm");
  const message = document.getElementById("achievementsMessage");
  const listWrap = document.getElementById("achievementsList");
  if (!form || !message || !listWrap) {
    return;
  }

  const load = async () => {
    const data = await api("/api/achievements");
    renderGenericList(
      "achievementsList",
      data.achievements || [],
      (item) => `
        <div class="generic-item-head">
          <h4>${escapeHtml(item.title)}</h4>
          <button type="button" class="danger-btn" data-delete-achievement="${item.id}">Delete</button>
        </div>
        <p><strong>Category:</strong> ${escapeHtml(item.category || "General")}</p>
        <p>${escapeHtml(item.description || "No description provided.")}</p>
      `,
      "No achievements added yet."
    );
  };

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const payload = {
      title: getFormValue(form, "title"),
      category: getFormValue(form, "category"),
      description: getFormValue(form, "description")
    };
    if (!payload.title) {
      setMessage(message, "Title is required.", "error");
      return;
    }
    try {
      await api("/api/achievements", { method: "POST", body: JSON.stringify(payload) });
      form.reset();
      setMessage(message, "Achievement saved.", "success");
      await load();
    } catch (error) {
      setMessage(message, error.message, "error");
    }
  });

  listWrap.addEventListener("click", async (event) => {
    const target = event.target.closest("[data-delete-achievement]");
    if (!target) return;
    const id = target.getAttribute("data-delete-achievement");
    try {
      await api(`/api/achievements/${id}`, { method: "DELETE" });
      setMessage(message, "Achievement removed.", "success");
      await load();
    } catch (error) {
      setMessage(message, error.message, "error");
    }
  });

  await load();
}

function renderResumeCard(resume) {
  const card = document.getElementById("resumeCard");
  if (!card) {
    return;
  }
  if (!resume) {
    card.className = "resume-card-empty";
    card.textContent = "Generated resume is not available yet.";
    return;
  }

  const experienceMarkup = (resume.experiences || [])
    .map(
      (item) => `
        <div class="resume-item">
          <strong>${escapeHtml(item.role)} - ${escapeHtml(item.company)}</strong>
          <span>${escapeHtml(item.start_date)} to ${escapeHtml(item.is_current ? "Present" : item.end_date || "")}</span>
          <p>${escapeHtml(item.description || "")}</p>
        </div>
      `
    )
    .join("");
  const projectMarkup = (resume.projects || [])
    .map(
      (item) => `
        <div class="resume-item">
          <strong>${escapeHtml(item.title)}</strong>
          <span>${escapeHtml(item.tech_stack)}</span>
          <p>${escapeHtml(item.impact || "")}</p>
        </div>
      `
    )
    .join("");
  const certificationMarkup = (resume.certifications || [])
    .map((item) => `<li>${escapeHtml(item.name)} - ${escapeHtml(item.issuer)} (${escapeHtml(item.completion_date)})</li>`)
    .join("");
  const achievementMarkup = (resume.achievements || [])
    .map((item) => `<li>${escapeHtml(item.title)}${item.category ? ` - ${escapeHtml(item.category)}` : ""}</li>`)
    .join("");
  const fallbackPhoto =
    "data:image/svg+xml;utf8," +
    encodeURIComponent(
      "<svg xmlns='http://www.w3.org/2000/svg' width='160' height='160'>" +
        "<rect width='100%' height='100%' fill='#d8e3e3'/>" +
        "<circle cx='80' cy='62' r='28' fill='#8ca3a3'/>" +
        "<rect x='34' y='102' width='92' height='36' rx='18' fill='#8ca3a3'/>" +
      "</svg>"
    );
  const summaryText = resume.summary || "Professional profile summary not added yet.";
  const profileDetails = [
    resume.education?.degree,
    resume.education?.college,
    resume.targetRole
  ]
    .filter(Boolean)
    .map((value) => escapeHtml(value))
    .join(" | ");

  card.className = "resume-card";
  card.innerHTML = `
    <div id="generatedResumeDocument" class="generated-resume-doc">
      <aside class="resume-left">
        <div class="resume-photo-wrap">
          <img id="resumePhotoElement" src="${fallbackPhoto}" alt="Profile photo" class="resume-photo">
        </div>
        <section class="resume-side-section">
          <h4>Profile</h4>
          <p>${profileDetails || "Add education and target role in profile to complete this block."}</p>
          <p>${escapeHtml(summaryText)}</p>
        </section>
        <section class="resume-side-section">
          <h4>Contact</h4>
          <ul>
            <li>${escapeHtml(resume.phone || "Phone not added")}</li>
            <li>${escapeHtml(resume.email || "Email not added")}</li>
            <li>${escapeHtml(resume.location || "Location not added")}</li>
            ${resume.linkedinUrl ? `<li><a href="${escapeHtml(resume.linkedinUrl)}" target="_blank" rel="noopener">${escapeHtml(resume.linkedinUrl)}</a></li>` : ""}
          </ul>
        </section>
        <section class="resume-side-section">
          <h4>Skills</h4>
          <p>${escapeHtml((resume.skills || []).join(", ") || "Skills not added yet")}</p>
        </section>
      </aside>
      <main class="resume-right">
        <header class="resume-top">
          <h2>${escapeHtml(resume.fullName)}</h2>
          <p>${escapeHtml(resume.targetRole || "Professional Candidate")}</p>
        </header>
        <section class="resume-main-section">
          <h3>Education</h3>
          <p>${escapeHtml(resume.education.degree || "")}${resume.education.college ? ` - ${escapeHtml(resume.education.college)}` : "Education details not added"}</p>
        </section>
        <section class="resume-main-section">
          <h3>Language</h3>
          <p>${escapeHtml(resume.language || "Language details not added")}</p>
        </section>
        <section class="resume-main-section">
          <h3>Experience</h3>
          ${experienceMarkup || "<p>No experience added yet.</p>"}
        </section>
        <section class="resume-main-section">
          <h3>Projects</h3>
          ${projectMarkup || "<p>No projects added yet.</p>"}
        </section>
        <section class="resume-main-section">
          <h3>Certifications</h3>
          ${certificationMarkup ? `<ul>${certificationMarkup}</ul>` : "<p>No certifications added yet.</p>"}
        </section>
        <section class="resume-main-section">
          <h3>Achievements</h3>
          ${achievementMarkup ? `<ul>${achievementMarkup}</ul>` : "<p>No achievements added yet.</p>"}
        </section>
      </main>
    </div>
    <div class="resume-actions">
      <button type="button" class="edit-btn" id="downloadResumeBtn">Download Resume</button>
      <button type="button" class="edit-btn" id="printResumeBtn">Print / Save PDF</button>
    </div>
  `;

  const btn = document.getElementById("downloadResumeBtn");
  const resumePhoto = document.getElementById("resumePhotoElement");
  if (resumePhoto && resume.photoDataUrl) {
    resumePhoto.src = resume.photoDataUrl;
  }
  if (btn) {
    btn.addEventListener("click", async () => {
      const resumeNode = document.getElementById("generatedResumeDocument");
      if (!resumeNode) {
        alert("Resume preview is not ready.");
        return;
      }

      try {
        await downloadResumeAsPdf(resumeNode, `${resume.fullName || "resume"}-resume.pdf`);
      } catch (_error) {
        alert("Could not download PDF. Please use Print / Save PDF.");
      }
    });
  }
  const printBtn = document.getElementById("printResumeBtn");
  if (printBtn) {
    printBtn.addEventListener("click", () => {
      window.print();
    });
  }
}

async function initResumePage() {
  await requireAuth(false);
  const message = document.getElementById("resumeMessage");
  if (!message) {
    return;
  }

  const load = async () => {
    const resumeData = await api("/api/resume");
    renderResumeCard(resumeData.resume);
  };

  setMessage(message, "Resume preview is generated from your saved profile sections.", "info");
  await load();
}

async function initActivityPage() {
  await requireAuth(false);
  const list = document.getElementById("activityList");
  const timeline = document.getElementById("activityTimeline");
  if (!list || !timeline) {
    return;
  }

  const data = await api("/api/activity");
  renderGenericList(
    "activityList",
    data.logs || [],
    (item) => `
      <div class="generic-item-head">
        <h4>${escapeHtml(item.action)}</h4>
        <small>${escapeHtml(item.created_at)}</small>
      </div>
      <p>${escapeHtml(item.details || "-")}</p>
    `,
    "No recent activity."
  );

  timeline.innerHTML = "";
  if (!(data.snapshots || []).length) {
    timeline.innerHTML = "<p class=\"form-message\">No completion timeline yet.</p>";
    return;
  }
  data.snapshots.forEach((point) => {
    const row = document.createElement("div");
    row.className = "trend-item";
    row.innerHTML = `
      <label>${escapeHtml(point.snapshot_date)}</label>
      <div class="trend-track"><span style="width:${Number(point.score)}%"></span></div>
      <strong>${Number(point.score)}%</strong>
    `;
    timeline.appendChild(row);
  });
}

function init() {
  if (window.location.protocol === "file:") {
    const pageName = window.location.pathname.split("/").pop() || "index.html";
    window.location.href = `http://localhost:3000/${pageName}`;
    return;
  }

  setupActiveSidebarLink();
  initLogoutButton();

  const page = getPage();
  if (page === "login") {
    initLoginPasswordToggle();
    initAuthForm("loginForm", "/api/auth/login");
  }

  if (page === "register") {
    initAuthForm("registerForm", "/api/auth/register");
  }

  if (page === "forgot-password") {
    initResetPasswordForm();
  }

  if (page === "dashboard") {
    initDashboardPage().catch((error) => {
      console.error(error);
      alert(error.message || "Unable to load dashboard");
    });
  }

  if (page === "profile") {
    initProfilePage().catch((error) => {
      console.error(error);
      alert(error.message || "Unable to load profile");
    });
  }

  if (page === "admin") {
    initAdminPage().catch((error) => {
      console.error(error);
      alert(error.message || "Unable to load admin data");
    });
  }

  if (page === "experience") {
    initExperiencePage().catch((error) => {
      console.error(error);
      alert(error.message || "Unable to load experience");
    });
  }

  if (page === "projects") {
    initProjectsPage().catch((error) => {
      console.error(error);
      alert(error.message || "Unable to load projects");
    });
  }

  if (page === "certifications") {
    initCertificationsPage().catch((error) => {
      console.error(error);
      alert(error.message || "Unable to load certifications");
    });
  }

  if (page === "achievements") {
    initAchievementsPage().catch((error) => {
      console.error(error);
      alert(error.message || "Unable to load achievements");
    });
  }

  if (page === "resume") {
    initResumePage().catch((error) => {
      console.error(error);
      alert(error.message || "Unable to load resume");
    });
  }

  if (page === "activity") {
    initActivityPage().catch((error) => {
      console.error(error);
      alert(error.message || "Unable to load activity");
    });
  }
}

document.addEventListener("DOMContentLoaded", init);

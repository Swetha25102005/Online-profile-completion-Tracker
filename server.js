const path = require("path");
const fs = require("fs");
const express = require("express");
const Database = require("better-sqlite3");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const cors = require("cors");
const crypto = require("crypto");
const { z } = require("zod");
const xss = require("xss");

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || "replace-this-in-production";
const IS_PROD = process.env.NODE_ENV === "production";
const DB_PATH = process.env.DB_PATH || path.join(__dirname, "data", "tracker.db");
const DATA_DIR = path.dirname(DB_PATH);

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");

const profileFieldMeta = [
  { key: "first_name", section: "Personal", weight: 5, label: "Add first name" },
  { key: "last_name", section: "Personal", weight: 5, label: "Add last name" },
  { key: "gender", section: "Personal", weight: 5, label: "Select gender" },
  { key: "country", section: "Personal", weight: 5, label: "Choose country" },
  { key: "language", section: "Personal", weight: 5, label: "Add primary language" },
  { key: "time_zone", section: "Personal", weight: 5, label: "Select time zone" },
  { key: "phone", section: "Contact", weight: 10, label: "Add phone number" },
  { key: "location", section: "Contact", weight: 5, label: "Add location" },
  { key: "bio", section: "Contact", weight: 10, label: "Write a professional bio" },
  { key: "linkedin_url", section: "Contact", weight: 10, label: "Add LinkedIn URL" },
  { key: "degree", section: "Education", weight: 10, label: "Add degree" },
  { key: "college", section: "Education", weight: 10, label: "Add college" },
  { key: "skills", section: "Skills", weight: 10, label: "List your skills" },
  { key: "photo_data_url", section: "Brand", weight: 10, label: "Upload a profile photo" }
];

const profileColumns = profileFieldMeta.map((item) => item.key);
const mandatoryProfileFields = [
  { key: "phone", label: "Phone" },
  { key: "location", label: "Location" },
  { key: "bio", label: "Bio" },
  { key: "degree", label: "Degree" },
  { key: "college", label: "College" },
  { key: "skills", label: "Skills" }
];

const registerSchema = z.object({
  fullName: z.string().min(2).max(60),
  email: z.string().email(),
  password: z.string().min(8).max(72)
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1)
});

const resetPasswordSchema = z
  .object({
    email: z.string().email(),
    newPassword: z.string().min(8).max(72),
    confirmNewPassword: z.string().min(8).max(72)
  })
  .refine((data) => data.newPassword === data.confirmNewPassword, {
    path: ["confirmNewPassword"],
    message: "Passwords do not match"
  });

const profileSchema = z.object({
  first_name: z.string().max(50).optional(),
  last_name: z.string().max(50).optional(),
  gender: z.string().max(20).optional(),
  country: z.string().max(40).optional(),
  language: z.string().max(40).optional(),
  time_zone: z.string().max(40).optional(),
  phone: z.string().max(30).optional(),
  location: z.string().max(80).optional(),
  bio: z.string().max(300).optional(),
  degree: z.string().max(80).optional(),
  college: z.string().max(120).optional(),
  skills: z.string().max(200).optional(),
  linkedin_url: z.string().url().max(200).optional().or(z.literal("")),
  photo_data_url: z.string().max(250000).optional()
});
const projectSchema = z.object({
  title: z.string().min(2).max(120),
  tech_stack: z.string().min(2).max(200),
  github_url: z.string().url().max(220).optional().or(z.literal("")),
  demo_url: z.string().url().max(220).optional().or(z.literal("")),
  impact: z.string().max(500).optional()
});
const certificationSchema = z.object({
  name: z.string().min(2).max(150),
  issuer: z.string().min(2).max(120),
  completion_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
});
const achievementSchema = z.object({
  title: z.string().min(2).max(160),
  category: z.string().max(80).optional(),
  description: z.string().max(500).optional()
});
const resumePreferencesSchema = z.object({
  template_key: z.enum(["software_engineer", "frontend_specialist", "support_operations"]).optional(),
  target_role: z.string().max(120).optional(),
  branding_summary: z.string().max(350).optional(),
  portfolio_links: z.string().max(500).optional()
});
const resumeFeedbackSchema = z.object({
  user_id: z.number().int().positive(),
  reviewer_name: z.string().min(2).max(80),
  reviewer_role: z.enum(["HR", "Peer", "Mentor"]),
  rating: z.number().int().min(1).max(5),
  comment: z.string().min(5).max(500)
});
const experienceSchema = z.object({
  role: z.string().min(2).max(80),
  company: z.string().min(2).max(120),
  start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal("")),
  is_current: z.boolean().optional(),
  description: z.string().max(500).optional()
});
function sanitizeInput(value) {
  if (typeof value !== "string") {
    return value;
  }
  return xss(value).trim();
}

function sanitizeRecord(record) {
  const cleaned = {};
  Object.keys(record).forEach((key) => {
    cleaned[key] = sanitizeInput(record[key]);
  });
  return cleaned;
}

function normalizeProfile(data) {
  const normalized = {};
  profileColumns.forEach((column) => {
    normalized[column] = sanitizeInput(data[column] || "");
  });
  return normalized;
}

function calculateProfileMetrics(profile) {
  const totalWeight = profileFieldMeta.reduce((sum, field) => sum + field.weight, 0);
  let filledWeight = 0;

  const sections = {
    Personal: { filled: 0, total: 0 },
    Contact: { filled: 0, total: 0 },
    Education: { filled: 0, total: 0 },
    Skills: { filled: 0, total: 0 },
    Brand: { filled: 0, total: 0 }
  };

  const checklist = [];

  profileFieldMeta.forEach((field) => {
    const value = (profile[field.key] || "").trim();
    const isFilled = value.length > 0;

    sections[field.section].total += field.weight;
    if (isFilled) {
      filledWeight += field.weight;
      sections[field.section].filled += field.weight;
    } else {
      checklist.push({
        field: field.key,
        label: field.label,
        priority: field.weight,
        section: field.section
      });
    }
  });

  const sectionCompletion = Object.entries(sections).map(([name, values]) => ({
    name,
    percent: values.total === 0 ? 0 : Math.round((values.filled / values.total) * 100)
  }));

  const score = totalWeight === 0 ? 0 : Math.round((filledWeight / totalWeight) * 100);

  let status = "Weak";
  if (score > 70) {
    status = "Strong";
  } else if (score > 30) {
    status = "Intermediate";
  }

  checklist.sort((a, b) => b.priority - a.priority);

  return {
    score,
    status,
    sectionCompletion,
    checklist: checklist.slice(0, 6)
  };
}

function getSectionFreshnessLabel(days) {
  if (days <= 14) {
    return "Fresh";
  }
  if (days <= 60) {
    return "Stable";
  }
  return "Stale";
}

function calculateFreshnessScore(sectionRows) {
  if (!sectionRows.length) {
    return 0;
  }

  const total = sectionRows.reduce((sum, row) => {
    if (row.daysSinceUpdate <= 14) {
      return sum + 100;
    }
    if (row.daysSinceUpdate <= 60) {
      return sum + 70;
    }
    return sum + 35;
  }, 0);

  return Math.round(total / sectionRows.length);
}

function getTemplateMeta(templateKey) {
  const templates = {
    software_engineer: {
      key: "software_engineer",
      label: "Software Engineer",
      highlight: "Balanced template for backend, full-stack, and core software roles."
    },
    frontend_specialist: {
      key: "frontend_specialist",
      label: "Frontend Specialist",
      highlight: "Template emphasizing UI delivery, client-side tech stack, and portfolio links."
    },
    support_operations: {
      key: "support_operations",
      label: "Support Operations",
      highlight: "Template focused on troubleshooting, reliability, and support-oriented achievements."
    }
  };

  return templates[templateKey] || templates.software_engineer;
}

function getDaysSince(dateValue) {
  if (!dateValue) {
    return null;
  }
  const row = db
    .prepare("SELECT CAST(julianday('now') - julianday(?) AS INTEGER) AS days_since")
    .get(dateValue);
  return Math.max(0, Number(row.days_since) || 0);
}

function parseSkills(skillsValue) {
  return String(skillsValue || "")
    .split(",")
    .map((skill) => sanitizeInput(skill).toLowerCase())
    .map((skill) => skill.trim())
    .filter(Boolean);
}

function buildRoleSuggestions(skillsValue) {
  const skills = parseSkills(skillsValue);
  if (!skills.length) {
    return [];
  }

  const hasSkill = (expected) => skills.some((item) => item === expected || item.includes(expected));
  const hasAllSkills = (requiredSkills) => requiredSkills.every((skill) => hasSkill(skill));

  const directRoleRules = [
    {
      title: "Software Developer",
      requiredSkills: ["java", "mysql"],
      reason:
        "You have Java and MySQL skills, so you can apply for software developer roles focused on application development and database-backed systems."
    },
    {
      title: "Frontend Developer",
      requiredSkills: ["html", "css", "react"],
      reason:
        "You have HTML, CSS, and React skills, so you can apply for frontend developer roles focused on responsive user interfaces."
    },
    {
      title: "Backend Developer",
      requiredSkills: ["node", "express", "sql"],
      reason:
        "You have Node.js, Express, and SQL skills, so you can apply for backend developer roles focused on APIs and server logic."
    },
    {
      title: "Support Engineer",
      requiredSkills: ["sql", "troubleshooting"],
      reason:
        "You have SQL and troubleshooting skills, so you can apply for support engineer roles focused on debugging and issue resolution."
    },
    {
      title: "QA Engineer",
      requiredSkills: ["testing", "selenium"],
      reason:
        "You have testing and Selenium skills, so you can apply for QA engineer roles focused on manual and automation testing."
    },
    {
      title: "Data Analyst",
      requiredSkills: ["sql", "excel"],
      reason:
        "You have SQL and Excel skills, so you can apply for data analyst roles focused on reporting and business insights."
    }
  ];

  const directMatches = directRoleRules
    .filter((rule) => hasAllSkills(rule.requiredSkills))
    .map((rule) => ({
      title: rule.title,
      matchedSkills: rule.requiredSkills,
      detail: `${rule.reason} Matched skills: ${rule.requiredSkills.join(", ")}.`
    }));

  if (directMatches.length) {
    return directMatches;
  }

  const roleRules = [
    {
      title: "Software Developer",
      matchSkills: ["java", "javascript", "python", "c", "c++", "sql", "mysql", "node", "react"],
      reason: "Your skills indicate broad programming and application development ability."
    },
    {
      title: "Frontend Developer",
      matchSkills: ["html", "css", "javascript", "react", "angular", "vue", "bootstrap"],
      reason: "Your skills align with building user interfaces and client-side features."
    },
    {
      title: "Backend Developer",
      matchSkills: ["node", "express", "java", "spring", "python", "sql", "mysql", "mongodb", "api"],
      reason: "Your skills fit server-side logic, APIs, and database-backed systems."
    },
    {
      title: "Support Engineer",
      matchSkills: ["sql", "linux", "networking", "troubleshooting", "support", "windows"],
      reason: "Your skills match production support and issue-resolution work."
    },
    {
      title: "QA Engineer",
      matchSkills: ["testing", "selenium", "automation", "postman", "jira", "quality"],
      reason: "Your skills suggest testing, validation, and release quality workflows."
    },
    {
      title: "Data Analyst",
      matchSkills: ["sql", "excel", "power bi", "tableau", "python", "analytics"],
      reason: "Your skills support reporting, dashboards, and data interpretation."
    }
  ];

  const matches = roleRules
    .map((rule) => {
      const matchedSkills = rule.matchSkills.filter((skill) => skills.some((item) => item.includes(skill)));
      return {
        title: rule.title,
        matchedSkills,
        score: matchedSkills.length,
        reason: rule.reason
      };
    })
    .filter((rule) => rule.score > 0)
    .sort((left, right) => right.score - left.score)
    .slice(0, 4)
    .map((rule) => ({
      title: rule.title,
      matchedSkills: rule.matchedSkills,
      detail: `${rule.reason} Matched skills: ${rule.matchedSkills.join(", ")}.`
    }));

  if (matches.length) {
    return matches;
  }

  return [
    {
      title: "General Associate Roles",
      matchedSkills: skills.slice(0, 3),
      detail: "Add targeted skill combinations such as Java and MySQL or HTML, CSS, and React to unlock specific job-role recommendations."
    }
  ];
}

function buildCareerRecommendations(profile, counts) {
  const skills = parseSkills(profile.skills || "");
  const degree = String(profile.degree || "").toLowerCase();
  const hasSkill = (expected) => skills.some((item) => item === expected || item.includes(expected));
  const hasAnySkill = (values) => values.some((value) => hasSkill(value));

  const roleRules = [
    {
      title: "Software Developer",
      skills: ["java", "mysql", "javascript", "python", "node", "sql"],
      contextScore: (counts.projects > 0 ? 1 : 0) + (counts.experience > 0 ? 1 : 0),
      reason: "Strong fit for software delivery and product feature development."
    },
    {
      title: "Frontend Developer",
      skills: ["html", "css", "react", "javascript", "ui", "ux"],
      contextScore: counts.projects > 0 ? 1 : 0,
      reason: "Good match for building responsive web interfaces."
    },
    {
      title: "Backend Developer",
      skills: ["node", "express", "java", "spring", "sql", "api"],
      contextScore: (counts.projects > 0 ? 1 : 0) + (counts.experience > 0 ? 1 : 0),
      reason: "Good fit for API design, integrations, and server-side systems."
    },
    {
      title: "Support Engineer",
      skills: ["sql", "troubleshooting", "networking", "linux", "support"],
      contextScore: counts.experience > 0 ? 1 : 0,
      reason: "Suitable for technical support, incident handling, and issue resolution."
    },
    {
      title: "QA Engineer",
      skills: ["testing", "selenium", "automation", "postman", "quality"],
      contextScore: counts.projects > 0 ? 1 : 0,
      reason: "Aligned with testing workflows and release quality assurance."
    },
    {
      title: "Data Analyst",
      skills: ["sql", "excel", "tableau", "power bi", "analytics", "python"],
      contextScore: counts.projects > 0 ? 1 : 0,
      reason: "Useful for reporting, data interpretation, and decision support."
    }
  ];

  const roles = roleRules
    .map((rule) => {
      const matchedSkills = rule.skills.filter((skill) => hasSkill(skill));
      const score = matchedSkills.length + rule.contextScore + (degree.includes("b.tech") ? 1 : 0);
      return {
        title: rule.title,
        score,
        matchedSkills,
        detail: `${rule.reason} Matched: ${matchedSkills.join(", ") || "profile context"}.`
      };
    })
    .filter((item) => item.score > 1)
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
    .map((item) => ({
      title: item.title,
      detail: item.detail
    }));

  const industryRules = [
    {
      name: "Software Product",
      check: () =>
        hasAnySkill(["java", "javascript", "node", "react", "python"]) &&
        (counts.projects > 0 || counts.experience > 0),
      reason: "Your stack and project profile align with software product teams."
    },
    {
      name: "IT Services & Support",
      check: () => hasAnySkill(["support", "troubleshooting", "sql", "linux", "networking"]),
      reason: "Your profile aligns with operations, support, and service reliability roles."
    },
    {
      name: "Data & Analytics",
      check: () => hasAnySkill(["sql", "excel", "tableau", "power bi", "analytics"]),
      reason: "Your skills align with analytics, reporting, and data-driven roles."
    },
    {
      name: "Cloud & DevOps",
      check: () => hasAnySkill(["aws", "azure", "gcp", "docker", "kubernetes", "devops"]),
      reason: "Your skills support cloud deployment and infrastructure operations."
    },
    {
      name: "E-commerce & Consumer Apps",
      check: () => hasAnySkill(["react", "javascript", "api", "sql"]) && counts.projects > 0,
      reason: "Your profile suggests fit for consumer-facing web and app products."
    }
  ];

  const industries = industryRules
    .filter((rule) => rule.check())
    .slice(0, 4)
    .map((rule) => ({
      name: rule.name,
      detail: rule.reason
    }));

  return { roles, industries };
}

function buildGeneratedResume(userId) {
  const user = db.prepare("SELECT full_name, email FROM users WHERE id = ?").get(userId);
  const profile = db.prepare("SELECT * FROM profiles WHERE user_id = ?").get(userId) || {};
  const preferences =
    db
      .prepare(
        `SELECT template_key, target_role, branding_summary, portfolio_links, updated_at
         FROM resume_preferences
         WHERE user_id = ?`
      )
      .get(userId) || {};
  const experiences = db
    .prepare(
      `SELECT role, company, start_date, end_date, is_current, description
       FROM experiences
       WHERE user_id = ?
       ORDER BY start_date DESC, id DESC`
    )
    .all(userId)
    .map((row) => ({
      ...row,
      is_current: Boolean(row.is_current)
    }));
  const projects = db
    .prepare(
      `SELECT title, tech_stack, github_url, demo_url, impact
       FROM projects
       WHERE user_id = ?
       ORDER BY id DESC`
    )
    .all(userId);
  const certifications = db
    .prepare(
      `SELECT name, issuer, completion_date
       FROM certifications
       WHERE user_id = ?
       ORDER BY completion_date DESC, id DESC`
    )
    .all(userId);
  const achievements = db
    .prepare(
      `SELECT title, category, description
       FROM achievements
       WHERE user_id = ?
       ORDER BY id DESC`
    )
    .all(userId);
  const feedback = db
    .prepare(
      `SELECT id, reviewer_name, reviewer_role, rating, comment, created_at
       FROM resume_feedback
       WHERE user_id = ?
       ORDER BY id DESC
       LIMIT 12`
    )
    .all(userId);

  const fullName =
    `${sanitizeInput(profile.first_name || "")} ${sanitizeInput(profile.last_name || "")}`.trim() ||
    sanitizeInput(user?.full_name || "User");

  const skills = String(profile.skills || "")
    .split(",")
    .map((item) => sanitizeInput(item))
    .map((item) => item.trim())
    .filter(Boolean);

  const latestSource = [
    profile.updated_at,
    ...db
      .prepare(
        `SELECT created_at AS updated_at FROM experiences WHERE user_id = ?
         UNION ALL
         SELECT created_at AS updated_at FROM projects WHERE user_id = ?
         UNION ALL
         SELECT created_at AS updated_at FROM certifications WHERE user_id = ?
         UNION ALL
         SELECT created_at AS updated_at FROM achievements WHERE user_id = ?`
      )
      .all(userId, userId, userId, userId)
      .map((row) => row.updated_at)
      .filter(Boolean)
  ]
    .filter(Boolean)
    .sort()
    .at(-1) || null;

  const template = getTemplateMeta(sanitizeInput(preferences.template_key || ""));
  const brandingSummary = sanitizeInput(preferences.branding_summary || profile.bio || "");
  const targetRole = sanitizeInput(preferences.target_role || "");
  const portfolioLinks = String(preferences.portfolio_links || "")
    .split(",")
    .map((item) => sanitizeInput(item))
    .map((item) => item.trim())
    .filter(Boolean);

  const missingSections = [];
  if (!(profile.bio || "").trim()) missingSections.push("Bio");
  if (!(profile.degree || "").trim() || !(profile.college || "").trim()) missingSections.push("Education");
  if (!skills.length) missingSections.push("Skills");
  if (!experiences.length) missingSections.push("Experience");
  if (!projects.length) missingSections.push("Projects");

  return {
    fullName,
    email: sanitizeInput(user?.email || ""),
    photoDataUrl: sanitizeInput(profile.photo_data_url || ""),
    phone: sanitizeInput(profile.phone || ""),
    location: sanitizeInput(profile.location || ""),
    language: sanitizeInput(profile.language || ""),
    linkedinUrl: sanitizeInput(profile.linkedin_url || ""),
    summary: sanitizeInput(profile.bio || ""),
    brandingSummary,
    portfolioLinks,
    targetRole,
    template,
    education: {
      degree: sanitizeInput(profile.degree || ""),
      college: sanitizeInput(profile.college || "")
    },
    skills,
    experiences,
    projects,
    certifications,
    achievements,
    feedback,
    generatedAt: new Date().toISOString(),
    updatedAt: latestSource,
    missingSections,
    isReady: missingSections.length === 0
  };
}

function calculateResumeStrength(userId, profile) {
  const skills = parseSkills(profile.skills || "");
  const experienceCount = db.prepare("SELECT COUNT(*) AS count FROM experiences WHERE user_id = ?").get(userId).count;
  const projectCount = db.prepare("SELECT COUNT(*) AS count FROM projects WHERE user_id = ?").get(userId).count;

  let score = 0;
  if (skills.length >= 6) {
    score += 45;
  } else if (skills.length >= 3) {
    score += 30;
  } else if (skills.length > 0) {
    score += 15;
  }

  if (experienceCount >= 2) {
    score += 35;
  } else if (experienceCount === 1) {
    score += 22;
  }

  if (projectCount >= 2) {
    score += 10;
  } else if (projectCount === 1) {
    score += 6;
  }

  if ((profile.degree || "").trim() && (profile.college || "").trim()) {
    score += 10;
  }

  let label = "Weak";
  if (score >= 70) {
    label = "Strong";
  } else if (score >= 35) {
    label = "Medium";
  }

  return {
    label,
    score,
    skillsCount: skills.length,
    keySkills: skills.slice(0, 6).join(", "),
    experienceCount
  };
}

function buildProfileInsights(userId, profile, metrics) {
  const counts = {
    experience: db.prepare("SELECT COUNT(*) AS count FROM experiences WHERE user_id = ?").get(userId).count,
    projects: db.prepare("SELECT COUNT(*) AS count FROM projects WHERE user_id = ?").get(userId).count,
    certifications: db.prepare("SELECT COUNT(*) AS count FROM certifications WHERE user_id = ?").get(userId).count,
    achievements: db.prepare("SELECT COUNT(*) AS count FROM achievements WHERE user_id = ?").get(userId).count
  };

  const generatedResume = buildGeneratedResume(userId);
  const resume = generatedResume.isReady
    ? { file_name: `${generatedResume.fullName || "resume"}.html`, updated_at: generatedResume.updatedAt }
    : null;

  const latestRows = {
    profile: db.prepare("SELECT updated_at FROM profiles WHERE user_id = ?").get(userId),
    experience: db.prepare("SELECT MAX(created_at) AS updated_at FROM experiences WHERE user_id = ?").get(userId),
    projects: db.prepare("SELECT MAX(created_at) AS updated_at FROM projects WHERE user_id = ?").get(userId),
    certifications: db.prepare("SELECT MAX(created_at) AS updated_at FROM certifications WHERE user_id = ?").get(userId),
    achievements: db.prepare("SELECT MAX(created_at) AS updated_at FROM achievements WHERE user_id = ?").get(userId),
    resume
  };

  const freshnessSections = [
    {
      key: "profile",
      label: "Profile details",
      updatedAt: latestRows.profile && latestRows.profile.updated_at ? latestRows.profile.updated_at : null
    },
    {
      key: "experience",
      label: "Experience",
      updatedAt: latestRows.experience && latestRows.experience.updated_at ? latestRows.experience.updated_at : null
    },
    {
      key: "projects",
      label: "Projects",
      updatedAt: latestRows.projects && latestRows.projects.updated_at ? latestRows.projects.updated_at : null
    },
    {
      key: "certifications",
      label: "Certifications",
      updatedAt: latestRows.certifications && latestRows.certifications.updated_at ? latestRows.certifications.updated_at : null
    },
    {
      key: "resume",
      label: "Resume",
      updatedAt: resume && resume.updated_at ? resume.updated_at : null
    }
  ].map((section) => {
    if (!section.updatedAt) {
      return {
        ...section,
        daysSinceUpdate: null,
        status: "Missing"
      };
    }

    const row = db
      .prepare("SELECT CAST(julianday('now') - julianday(?) AS INTEGER) AS days_since")
      .get(section.updatedAt);
    const daysSinceUpdate = Math.max(0, Number(row.days_since) || 0);

    return {
      ...section,
      daysSinceUpdate,
      status: getSectionFreshnessLabel(daysSinceUpdate)
    };
  });

  const nextActionCandidates = metrics.checklist.map((item) => ({
    title: item.label,
    detail: `Complete the ${item.section.toLowerCase()} section to gain ${item.priority} points.`,
    impact: item.priority,
    type: "field"
  }));

  if (counts.projects === 0) {
    nextActionCandidates.push({
      title: "Add your first project",
      detail: "Projects make the profile stronger for recruiters and portfolio reviews.",
      impact: 14,
      type: "projects"
    });
  }

  if (counts.experience === 0) {
    nextActionCandidates.push({
      title: "Add work experience",
      detail: "Even internships or freelance work improve profile readiness immediately.",
      impact: 13,
      type: "experience"
    });
  }

  if (!generatedResume.isReady) {
    nextActionCandidates.push({
      title: "Complete data needed for generated resume",
      detail: "Fill core sections so the system can generate a resume automatically.",
      impact: 12,
      type: "resume"
    });
  }

  if (counts.certifications === 0) {
    nextActionCandidates.push({
      title: "Add at least one certification",
      detail: "Certifications help validate skills and strengthen the academic profile.",
      impact: 8,
      type: "certifications"
    });
  }

  const staleSectionCandidates = freshnessSections
    .filter((section) => typeof section.daysSinceUpdate === "number" && section.daysSinceUpdate > 60)
    .map((section) => ({
      title: `Refresh ${section.label.toLowerCase()}`,
      detail: `${section.label} has not been updated in ${section.daysSinceUpdate} days.`,
      impact: 9,
      type: "freshness"
    }));

  nextActionCandidates.push(...staleSectionCandidates);

  nextActionCandidates.sort((a, b) => b.impact - a.impact);

  const consistencyChecks = [];

  if (generatedResume.isReady && counts.projects === 0) {
    consistencyChecks.push({
      severity: "medium",
      title: "Generated resume is weak on projects",
      detail: "Add projects so the generated resume has stronger proof-of-work content."
    });
  }

  if (generatedResume.isReady && !(profile.skills || "").trim()) {
    consistencyChecks.push({
      severity: "high",
      title: "Generated resume is missing skills",
      detail: "Add skills so the generated resume reflects your core capabilities."
    });
  }

  if (counts.experience > 0 && !(profile.bio || "").trim()) {
    consistencyChecks.push({
      severity: "medium",
      title: "Experience added without a professional bio",
      detail: "Summarize your background so recruiters understand the context behind the experience list."
    });
  }

  if (counts.certifications > 0 && !(profile.linkedin_url || "").trim()) {
    consistencyChecks.push({
      severity: "low",
      title: "Certifications added without a professional link",
      detail: "A LinkedIn or portfolio URL helps verify certifications and showcase credibility."
    });
  }

  if (counts.projects > 0 && counts.achievements === 0) {
    consistencyChecks.push({
      severity: "low",
      title: "Projects exist but no achievements are highlighted",
      detail: "Add awards, ranks, or outcomes so the profile shows measurable wins."
    });
  }

  if (!consistencyChecks.length) {
    consistencyChecks.push({
      severity: "ok",
      title: "Profile sections are aligned",
      detail: "Current profile data is consistent across core career sections."
    });
  }

  const freshnessScore = calculateFreshnessScore(
    freshnessSections.filter((section) => typeof section.daysSinceUpdate === "number")
  );
  const roleSuggestions = buildRoleSuggestions(profile.skills);
  const careerRecommendations = buildCareerRecommendations(profile, counts);

  let freshnessStatus = "Needs attention";
  if (freshnessScore >= 80) {
    freshnessStatus = "Fresh";
  } else if (freshnessScore >= 50) {
    freshnessStatus = "Stable";
  }

  return {
    counts: {
      ...counts,
      resume: generatedResume.isReady ? 1 : 0
    },
    nextBestActions: nextActionCandidates.slice(0, 4),
    roleSuggestions,
    careerRecommendations,
    freshness: {
      score: freshnessScore,
      status: freshnessStatus,
      sections: freshnessSections
    },
    consistencyChecks
  };
}

function saveDailySnapshot(userId, score) {
  db.prepare(
    `INSERT INTO profile_snapshots (user_id, snapshot_date, score)
     VALUES (?, DATE('now'), ?)
     ON CONFLICT(user_id, snapshot_date) DO UPDATE SET score = excluded.score`
  ).run(userId, score);
}

function logActivity(userId, action, details) {
  db.prepare(
    `INSERT INTO activity_logs (user_id, action, details)
     VALUES (?, ?, ?)`
  ).run(userId, action, details || "");
}

function createSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS profiles (
      user_id INTEGER PRIMARY KEY,
      first_name TEXT DEFAULT '',
      last_name TEXT DEFAULT '',
      gender TEXT DEFAULT '',
      country TEXT DEFAULT '',
      language TEXT DEFAULT '',
      time_zone TEXT DEFAULT '',
      phone TEXT DEFAULT '',
      location TEXT DEFAULT '',
      bio TEXT DEFAULT '',
      degree TEXT DEFAULT '',
      college TEXT DEFAULT '',
      skills TEXT DEFAULT '',
      linkedin_url TEXT DEFAULT '',
      photo_data_url TEXT DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS profile_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      snapshot_date TEXT NOT NULL,
      score INTEGER NOT NULL,
      UNIQUE(user_id, snapshot_date),
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS experiences (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      role TEXT NOT NULL,
      company TEXT NOT NULL,
      start_date TEXT NOT NULL,
      end_date TEXT DEFAULT '',
      is_current INTEGER NOT NULL DEFAULT 0,
      description TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      tech_stack TEXT NOT NULL,
      github_url TEXT DEFAULT '',
      demo_url TEXT DEFAULT '',
      impact TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS certifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      issuer TEXT NOT NULL,
      completion_date TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS achievements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      category TEXT DEFAULT '',
      description TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS resumes (
      user_id INTEGER PRIMARY KEY,
      file_name TEXT NOT NULL,
      file_data_url TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS resume_preferences (
      user_id INTEGER PRIMARY KEY,
      template_key TEXT NOT NULL DEFAULT 'software_engineer',
      target_role TEXT DEFAULT '',
      branding_summary TEXT DEFAULT '',
      portfolio_links TEXT DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS resume_feedback (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      reviewer_name TEXT NOT NULL,
      reviewer_role TEXT NOT NULL,
      rating INTEGER NOT NULL,
      comment TEXT NOT NULL,
      created_by INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS activity_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      action TEXT NOT NULL,
      details TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );
  `);
}

function seedAdminUser() {
  const adminEmail = "admin@tracker.com";
  const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(adminEmail);
  if (existing) {
    return;
  }

  const hash = bcrypt.hashSync("Admin@123", 12);
  const insert = db.prepare(
    "INSERT INTO users (full_name, email, password_hash, role) VALUES (?, ?, ?, ?)"
  );
  const result = insert.run("System Admin", adminEmail, hash, "admin");

  db.prepare(
    `INSERT INTO profiles (user_id) VALUES (?)`
  ).run(result.lastInsertRowid);
}

function issueAuthCookies(res, user) {
  const token = jwt.sign({ sub: user.id, role: user.role }, JWT_SECRET, { expiresIn: "7d" });
  const csrfToken = crypto.randomBytes(24).toString("hex");

  res.cookie("auth_token", token, {
    httpOnly: true,
    secure: IS_PROD,
    sameSite: "lax",
    maxAge: 7 * 24 * 60 * 60 * 1000
  });

  res.cookie("csrf_token", csrfToken, {
    httpOnly: false,
    secure: IS_PROD,
    sameSite: "lax",
    maxAge: 7 * 24 * 60 * 60 * 1000
  });

  return { csrfToken, token };
}

function clearAuthCookies(res) {
  res.clearCookie("auth_token");
  res.clearCookie("csrf_token");
}

function authRequired(req, res, next) {
  const bearer = req.headers.authorization && req.headers.authorization.startsWith("Bearer ")
    ? req.headers.authorization.slice(7)
    : "";
  const token = bearer || req.cookies.auth_token;
  if (!token) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  try {
    const payload = jwt.verify(token, JWT_SECRET);
    req.user = { id: payload.sub, role: payload.role };
    return next();
  } catch (error) {
    return res.status(401).json({ message: "Invalid session" });
  }
}

function adminRequired(req, res, next) {
  if (req.user.role !== "admin") {
    return res.status(403).json({ message: "Admin access required" });
  }
  return next();
}

function csrfRequired(req, res, next) {
  const method = req.method.toUpperCase();
  if (["GET", "HEAD", "OPTIONS"].includes(method)) {
    return next();
  }

  if (
    req.path.startsWith("/api/auth/login") ||
    req.path.startsWith("/api/auth/register") ||
    req.path.startsWith("/api/auth/reset-password")
  ) {
    return next();
  }

  const hasBearerToken = req.headers.authorization && req.headers.authorization.startsWith("Bearer ");
  if (hasBearerToken) {
    return next();
  }

  const cookieToken = req.cookies.csrf_token;
  const headerToken = req.headers["x-csrf-token"];

  if (!cookieToken || !headerToken || cookieToken !== headerToken) {
    return res.status(403).json({ message: "CSRF validation failed" });
  }

  return next();
}

createSchema();
seedAdminUser();

app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "350kb" }));
app.use(cookieParser());
app.use(
  cors({
    origin: true,
    credentials: true
  })
);
app.use(csrfRequired);
app.use(express.static(__dirname));

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Too many auth attempts. Please try again later." }
});

app.post("/api/auth/register", authLimiter, (req, res) => {
  try {
    const parsed = registerSchema.parse(sanitizeRecord(req.body));

    const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(parsed.email.toLowerCase());
    if (existing) {
      return res.status(409).json({ message: "Email already registered" });
    }

    const passwordHash = bcrypt.hashSync(parsed.password, 12);
    const insertUser = db.prepare(
      "INSERT INTO users (full_name, email, password_hash, role) VALUES (?, ?, ?, 'user')"
    );

    const result = insertUser.run(parsed.fullName, parsed.email.toLowerCase(), passwordHash);
    db.prepare("INSERT INTO profiles (user_id) VALUES (?)").run(result.lastInsertRowid);

    const user = {
      id: result.lastInsertRowid,
      fullName: parsed.fullName,
      email: parsed.email.toLowerCase(),
      role: "user"
    };

    const { csrfToken, token } = issueAuthCookies(res, user);

    return res.status(201).json({ user, csrfToken, token });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ message: error.issues[0].message });
    }
    return res.status(500).json({ message: "Unable to register right now" });
  }
});

app.post("/api/auth/login", authLimiter, (req, res) => {
  try {
    const parsed = loginSchema.parse(sanitizeRecord(req.body));
    const user = db
      .prepare("SELECT id, full_name, email, password_hash, role FROM users WHERE email = ?")
      .get(parsed.email.toLowerCase());

    if (!user || !bcrypt.compareSync(parsed.password, user.password_hash)) {
      return res.status(401).json({ message: "Invalid email or password" });
    }

    const safeUser = {
      id: user.id,
      fullName: user.full_name,
      email: user.email,
      role: user.role
    };

    const { csrfToken, token } = issueAuthCookies(res, safeUser);

    return res.json({ user: safeUser, csrfToken, token });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ message: error.issues[0].message });
    }
    return res.status(500).json({ message: "Unable to login right now" });
  }
});

app.post("/api/auth/reset-password", authLimiter, (req, res) => {
  try {
    const parsed = resetPasswordSchema.parse(sanitizeRecord(req.body));
    const email = parsed.email.toLowerCase();
    const user = db.prepare("SELECT id FROM users WHERE email = ?").get(email);

    if (!user) {
      return res.status(404).json({ message: "Account not found for this email" });
    }

    const passwordHash = bcrypt.hashSync(parsed.newPassword, 12);
    db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(passwordHash, user.id);
    logActivity(user.id, "PASSWORD_RESET", "Password updated from forgot password flow");

    return res.json({ message: "Password updated successfully. Please login." });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ message: error.issues[0].message });
    }
    return res.status(500).json({ message: "Unable to reset password right now" });
  }
});

app.post("/api/auth/logout", authRequired, (req, res) => {
  clearAuthCookies(res);
  return res.json({ message: "Logged out" });
});

app.get("/api/auth/me", authRequired, (req, res) => {
  const user = db.prepare("SELECT id, full_name, email, role FROM users WHERE id = ?").get(req.user.id);
  if (!user) {
    clearAuthCookies(res);
    return res.status(401).json({ message: "Unauthorized" });
  }

  const issued = issueAuthCookies(res, { id: user.id, role: user.role });
  const csrfToken = req.cookies.csrf_token || issued.csrfToken;

  return res.json({
    user: {
      id: user.id,
      fullName: user.full_name,
      email: user.email,
      role: user.role
    },
    csrfToken,
    token: issued.token
  });
});

app.get("/api/profile", authRequired, (req, res) => {
  const profile = db.prepare("SELECT * FROM profiles WHERE user_id = ?").get(req.user.id) || { user_id: req.user.id };
  const metrics = calculateProfileMetrics(profile);
  const insights = buildProfileInsights(req.user.id, profile, metrics);

  return res.json({
    profile: normalizeProfile(profile),
    metrics,
    insights
  });
});

app.put("/api/profile", authRequired, (req, res) => {
  try {
    const parsed = profileSchema.parse(sanitizeRecord(req.body));
    const existing = db.prepare("SELECT * FROM profiles WHERE user_id = ?").get(req.user.id) || {};
    const payload = normalizeProfile({ ...existing, ...parsed });

    const missingMandatory = mandatoryProfileFields
      .filter((field) => !(payload[field.key] || "").trim())
      .map((field) => field.label);

    if (missingMandatory.length > 0) {
      return res.status(400).json({
        message: `Required fields missing: ${missingMandatory.join(", ")}`
      });
    }

    db.prepare(
      `INSERT INTO profiles (
        user_id, first_name, last_name, gender, country, language, time_zone,
        phone, location, bio, degree, college, skills, linkedin_url, photo_data_url, updated_at
      ) VALUES (
        @user_id, @first_name, @last_name, @gender, @country, @language, @time_zone,
        @phone, @location, @bio, @degree, @college, @skills, @linkedin_url, @photo_data_url, CURRENT_TIMESTAMP
      )
      ON CONFLICT(user_id) DO UPDATE SET
        first_name = excluded.first_name,
        last_name = excluded.last_name,
        gender = excluded.gender,
        country = excluded.country,
        language = excluded.language,
        time_zone = excluded.time_zone,
        phone = excluded.phone,
        location = excluded.location,
        bio = excluded.bio,
        degree = excluded.degree,
        college = excluded.college,
        skills = excluded.skills,
        linkedin_url = excluded.linkedin_url,
        photo_data_url = excluded.photo_data_url,
        updated_at = CURRENT_TIMESTAMP`
    ).run({ user_id: req.user.id, ...payload });

    const profile = db.prepare("SELECT * FROM profiles WHERE user_id = ?").get(req.user.id);
    const metrics = calculateProfileMetrics(profile);
    const insights = buildProfileInsights(req.user.id, profile, metrics);
    saveDailySnapshot(req.user.id, metrics.score);
    logActivity(req.user.id, "PROFILE_UPDATED", `Score ${metrics.score}%`);

    return res.json({
      message: "Profile updated",
      profile: normalizeProfile(profile),
      metrics,
      insights
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ message: error.issues[0].message });
    }
    return res.status(500).json({ message: "Unable to save profile" });
  }
});

app.get("/api/experience", authRequired, (req, res) => {
  const rows = db
    .prepare(
      `SELECT id, role, company, start_date, end_date, is_current, description, created_at
       FROM experiences
       WHERE user_id = ?
       ORDER BY start_date DESC, id DESC`
    )
    .all(req.user.id)
    .map((row) => ({
      ...row,
      is_current: Boolean(row.is_current)
    }));
  return res.json({ experiences: rows });
});

app.post("/api/experience", authRequired, (req, res) => {
  try {
    const parsed = experienceSchema.parse(sanitizeRecord(req.body));
    const payload = {
      role: sanitizeInput(parsed.role),
      company: sanitizeInput(parsed.company),
      start_date: parsed.start_date,
      end_date: parsed.is_current ? "" : sanitizeInput(parsed.end_date || ""),
      is_current: parsed.is_current ? 1 : 0,
      description: sanitizeInput(parsed.description || "")
    };

    const result = db
      .prepare(
        `INSERT INTO experiences (user_id, role, company, start_date, end_date, is_current, description)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        req.user.id,
        payload.role,
        payload.company,
        payload.start_date,
        payload.end_date,
        payload.is_current,
        payload.description
      );

    const created = db
      .prepare(
        `SELECT id, role, company, start_date, end_date, is_current, description, created_at
         FROM experiences WHERE id = ?`
      )
      .get(result.lastInsertRowid);
    logActivity(req.user.id, "EXPERIENCE_ADDED", `${created.role} @ ${created.company}`);

    return res.status(201).json({
      message: "Experience added",
      experience: { ...created, is_current: Boolean(created.is_current) }
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ message: error.issues[0].message });
    }
    return res.status(500).json({ message: "Unable to save experience" });
  }
});

app.delete("/api/experience/:id", authRequired, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ message: "Invalid experience id" });
  }

  const result = db.prepare("DELETE FROM experiences WHERE id = ? AND user_id = ?").run(id, req.user.id);
  if (!result.changes) {
    return res.status(404).json({ message: "Experience not found" });
  }
  logActivity(req.user.id, "EXPERIENCE_DELETED", `Experience id ${id}`);
  return res.json({ message: "Experience removed" });
});

app.get("/api/projects", authRequired, (req, res) => {
  const rows = db
    .prepare(
      `SELECT id, title, tech_stack, github_url, demo_url, impact, created_at
       FROM projects WHERE user_id = ? ORDER BY id DESC`
    )
    .all(req.user.id);
  return res.json({ projects: rows });
});

app.post("/api/projects", authRequired, (req, res) => {
  try {
    const parsed = projectSchema.parse(sanitizeRecord(req.body));
    const payload = {
      title: sanitizeInput(parsed.title),
      tech_stack: sanitizeInput(parsed.tech_stack),
      github_url: sanitizeInput(parsed.github_url || ""),
      demo_url: sanitizeInput(parsed.demo_url || ""),
      impact: sanitizeInput(parsed.impact || "")
    };

    const result = db
      .prepare(
        `INSERT INTO projects (user_id, title, tech_stack, github_url, demo_url, impact)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(req.user.id, payload.title, payload.tech_stack, payload.github_url, payload.demo_url, payload.impact);

    const created = db
      .prepare(
        `SELECT id, title, tech_stack, github_url, demo_url, impact, created_at
         FROM projects WHERE id = ?`
      )
      .get(result.lastInsertRowid);
    logActivity(req.user.id, "PROJECT_ADDED", created.title);
    return res.status(201).json({ project: created });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ message: error.issues[0].message });
    }
    return res.status(500).json({ message: "Unable to save project" });
  }
});

app.delete("/api/projects/:id", authRequired, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ message: "Invalid project id" });
  }
  const result = db.prepare("DELETE FROM projects WHERE id = ? AND user_id = ?").run(id, req.user.id);
  if (!result.changes) {
    return res.status(404).json({ message: "Project not found" });
  }
  logActivity(req.user.id, "PROJECT_DELETED", `Project id ${id}`);
  return res.json({ message: "Project removed" });
});

app.get("/api/certifications", authRequired, (req, res) => {
  const rows = db
    .prepare(
      `SELECT id, name, issuer, completion_date, created_at
       FROM certifications WHERE user_id = ? ORDER BY completion_date DESC, id DESC`
    )
    .all(req.user.id);
  return res.json({ certifications: rows });
});

app.post("/api/certifications", authRequired, (req, res) => {
  try {
    const parsed = certificationSchema.parse(sanitizeRecord(req.body));
    const payload = {
      name: sanitizeInput(parsed.name),
      issuer: sanitizeInput(parsed.issuer),
      completion_date: parsed.completion_date
    };
    const result = db
      .prepare(
        `INSERT INTO certifications (user_id, name, issuer, completion_date)
         VALUES (?, ?, ?, ?)`
      )
      .run(req.user.id, payload.name, payload.issuer, payload.completion_date);
    const created = db
      .prepare(
        `SELECT id, name, issuer, completion_date, created_at
         FROM certifications WHERE id = ?`
      )
      .get(result.lastInsertRowid);
    logActivity(req.user.id, "CERTIFICATION_ADDED", created.name);
    return res.status(201).json({ certification: created });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ message: error.issues[0].message });
    }
    return res.status(500).json({ message: "Unable to save certification" });
  }
});

app.delete("/api/certifications/:id", authRequired, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ message: "Invalid certification id" });
  }
  const result = db.prepare("DELETE FROM certifications WHERE id = ? AND user_id = ?").run(id, req.user.id);
  if (!result.changes) {
    return res.status(404).json({ message: "Certification not found" });
  }
  logActivity(req.user.id, "CERTIFICATION_DELETED", `Certification id ${id}`);
  return res.json({ message: "Certification removed" });
});

app.get("/api/achievements", authRequired, (req, res) => {
  const rows = db
    .prepare(
      `SELECT id, title, category, description, created_at
       FROM achievements WHERE user_id = ? ORDER BY id DESC`
    )
    .all(req.user.id);
  return res.json({ achievements: rows });
});

app.post("/api/achievements", authRequired, (req, res) => {
  try {
    const parsed = achievementSchema.parse(sanitizeRecord(req.body));
    const payload = {
      title: sanitizeInput(parsed.title),
      category: sanitizeInput(parsed.category || ""),
      description: sanitizeInput(parsed.description || "")
    };
    const result = db
      .prepare(
        `INSERT INTO achievements (user_id, title, category, description)
         VALUES (?, ?, ?, ?)`
      )
      .run(req.user.id, payload.title, payload.category, payload.description);
    const created = db
      .prepare(
        `SELECT id, title, category, description, created_at
         FROM achievements WHERE id = ?`
      )
      .get(result.lastInsertRowid);
    logActivity(req.user.id, "ACHIEVEMENT_ADDED", created.title);
    return res.status(201).json({ achievement: created });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ message: error.issues[0].message });
    }
    return res.status(500).json({ message: "Unable to save achievement" });
  }
});

app.delete("/api/achievements/:id", authRequired, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ message: "Invalid achievement id" });
  }
  const result = db.prepare("DELETE FROM achievements WHERE id = ? AND user_id = ?").run(id, req.user.id);
  if (!result.changes) {
    return res.status(404).json({ message: "Achievement not found" });
  }
  logActivity(req.user.id, "ACHIEVEMENT_DELETED", `Achievement id ${id}`);
  return res.json({ message: "Achievement removed" });
});

app.get("/api/resume", authRequired, (req, res) => {
  const resume = buildGeneratedResume(req.user.id);
  return res.json({ resume });
});

app.get("/api/resume/preferences", authRequired, (req, res) => {
  const preferences =
    db
      .prepare(
        `SELECT template_key, target_role, branding_summary, portfolio_links, updated_at
         FROM resume_preferences
         WHERE user_id = ?`
      )
      .get(req.user.id) || {
      template_key: "software_engineer",
      target_role: "",
      branding_summary: "",
      portfolio_links: "",
      updated_at: null
    };
  return res.json({ preferences });
});

app.put("/api/resume/preferences", authRequired, (req, res) => {
  try {
    const parsed = resumePreferencesSchema.parse(sanitizeRecord(req.body));
    const payload = {
      template_key: sanitizeInput(parsed.template_key || "software_engineer"),
      target_role: sanitizeInput(parsed.target_role || ""),
      branding_summary: sanitizeInput(parsed.branding_summary || ""),
      portfolio_links: sanitizeInput(parsed.portfolio_links || "")
    };

    db.prepare(
      `INSERT INTO resume_preferences (user_id, template_key, target_role, branding_summary, portfolio_links, updated_at)
       VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(user_id) DO UPDATE SET
         template_key = excluded.template_key,
         target_role = excluded.target_role,
         branding_summary = excluded.branding_summary,
         portfolio_links = excluded.portfolio_links,
         updated_at = CURRENT_TIMESTAMP`
    ).run(req.user.id, payload.template_key, payload.target_role, payload.branding_summary, payload.portfolio_links);
    logActivity(req.user.id, "RESUME_TEMPLATE_UPDATED", payload.template_key);

    const preferences = db
      .prepare(
        `SELECT template_key, target_role, branding_summary, portfolio_links, updated_at
         FROM resume_preferences
         WHERE user_id = ?`
      )
      .get(req.user.id);

    return res.json({ message: "Resume preferences updated", preferences });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ message: error.issues[0].message });
    }
    return res.status(500).json({ message: "Unable to update resume preferences" });
  }
});

app.get("/api/resume/feedback", authRequired, (req, res) => {
  const requestedUserId = Number(req.query.userId || req.user.id);
  const userId = req.user.role === "admin" && Number.isInteger(requestedUserId) ? requestedUserId : req.user.id;
  const feedback = db
    .prepare(
      `SELECT id, user_id, reviewer_name, reviewer_role, rating, comment, created_at
       FROM resume_feedback
       WHERE user_id = ?
       ORDER BY id DESC
       LIMIT 60`
    )
    .all(userId);
  return res.json({ feedback });
});

app.post("/api/resume/feedback", authRequired, (req, res) => {
  try {
    const parsed = resumeFeedbackSchema.parse(req.body);
    const targetUserId = req.user.role === "admin" ? parsed.user_id : req.user.id;
    const targetUser = db.prepare("SELECT id FROM users WHERE id = ?").get(targetUserId);
    if (!targetUser) {
      return res.status(404).json({ message: "Target user not found" });
    }

    const payload = {
      reviewer_name: sanitizeInput(parsed.reviewer_name),
      reviewer_role: sanitizeInput(parsed.reviewer_role),
      rating: parsed.rating,
      comment: sanitizeInput(parsed.comment)
    };

    const result = db
      .prepare(
        `INSERT INTO resume_feedback (user_id, reviewer_name, reviewer_role, rating, comment, created_by)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(targetUserId, payload.reviewer_name, payload.reviewer_role, payload.rating, payload.comment, req.user.id);
    logActivity(targetUserId, "RESUME_FEEDBACK_ADDED", `${payload.reviewer_role} feedback`);

    const created = db
      .prepare(
        `SELECT id, user_id, reviewer_name, reviewer_role, rating, comment, created_at
         FROM resume_feedback
         WHERE id = ?`
      )
      .get(result.lastInsertRowid);

    return res.status(201).json({ message: "Feedback submitted", feedback: created });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ message: error.issues[0].message });
    }
    return res.status(500).json({ message: "Unable to save feedback" });
  }
});

app.get("/api/activity", authRequired, (req, res) => {
  const logs = db
    .prepare(
      `SELECT id, action, details, created_at
       FROM activity_logs
       WHERE user_id = ?
       ORDER BY id DESC
       LIMIT 80`
    )
    .all(req.user.id);
  const snapshots = db
    .prepare(
      `SELECT snapshot_date, score
       FROM profile_snapshots
       WHERE user_id = ?
       ORDER BY snapshot_date DESC
       LIMIT 30`
    )
    .all(req.user.id)
    .reverse();
  return res.json({ logs, snapshots });
});

app.get("/api/admin/users", authRequired, adminRequired, (req, res) => {
  const search = sanitizeInput(req.query.search || "");
  const strength = sanitizeInput(req.query.strength || "").toLowerCase();
  const sortBy = ["created_at", "full_name", "email", "score", "resume_score", "experience_count"].includes(req.query.sortBy)
    ? req.query.sortBy
    : "created_at";
  const order = req.query.order === "asc" ? "ASC" : "DESC";

  const users = db.prepare("SELECT id, full_name, email, role, created_at FROM users WHERE role = 'user'").all();

  const rows = users
    .map((user) => {
      const profile = db.prepare("SELECT * FROM profiles WHERE user_id = ?").get(user.id) || {};
      const metrics = calculateProfileMetrics(profile);
      const resumeStrength = calculateResumeStrength(user.id, profile);
      const generatedResume = buildGeneratedResume(user.id);
      const lastLog = db
        .prepare("SELECT created_at FROM activity_logs WHERE user_id = ? ORDER BY id DESC LIMIT 1")
        .get(user.id);
      const daysSinceLastActivity = getDaysSince(lastLog ? lastLog.created_at : null);
      return {
        id: user.id,
        fullName: user.full_name,
        email: user.email,
        role: user.role,
        createdAt: user.created_at,
        score: metrics.score,
        status: resumeStrength.label,
        resumeScore: resumeStrength.score,
        experienceCount: resumeStrength.experienceCount,
        skillsPreview: resumeStrength.keySkills || "No skills added",
        resumeReady: generatedResume.isReady,
        resumeStatus: generatedResume.isReady ? "Ready" : "Draft",
        lastActivityAt: lastLog ? lastLog.created_at : null,
        engagement:
          typeof daysSinceLastActivity === "number"
            ? daysSinceLastActivity <= 7
              ? "Active"
              : daysSinceLastActivity <= 30
                ? "Low"
                : "Inactive"
            : "Inactive"
      };
    })
    .filter((row) => {
      if (!strength) {
        return true;
      }
      if (strength === "medium" || strength === "moderate") {
        return row.status.toLowerCase() === "medium";
      }
      return row.status.toLowerCase() === strength;
    })
    .filter((row) => {
      if (!search) {
        return true;
      }
      const haystack = `${row.fullName} ${row.email} ${row.status} ${row.resumeStatus}`.toLowerCase();
      return haystack.includes(search.toLowerCase());
    });

  rows.sort((a, b) => {
    let left =
      a[
        sortBy === "full_name"
          ? "fullName"
          : sortBy === "created_at"
            ? "createdAt"
            : sortBy === "resume_score"
              ? "resumeScore"
              : sortBy === "experience_count"
                ? "experienceCount"
                : sortBy
      ];
    let right =
      b[
        sortBy === "full_name"
          ? "fullName"
          : sortBy === "created_at"
            ? "createdAt"
            : sortBy === "resume_score"
              ? "resumeScore"
              : sortBy === "experience_count"
                ? "experienceCount"
                : sortBy
      ];

    if (typeof left === "string") {
      left = left.toLowerCase();
      right = String(right).toLowerCase();
    }

    if (left < right) {
      return order === "ASC" ? -1 : 1;
    }
    if (left > right) {
      return order === "ASC" ? 1 : -1;
    }
    return 0;
  });

  return res.json({ users: rows });
});

app.get("/api/admin/users/:id/resume", authRequired, adminRequired, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ message: "Invalid user id" });
  }
  try {
    const user = db.prepare("SELECT id FROM users WHERE id = ? AND role = 'user'").get(id);
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    const resume = buildGeneratedResume(id);
    return res.json({ resume });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ message: "Unable to load selected user resume" });
  }
});

app.get("/api/admin/stats", authRequired, adminRequired, (req, res) => {
  const users = db.prepare("SELECT id FROM users WHERE role = 'user'").all();

  let totalScore = 0;
  const buckets = {
    Weak: 0,
    Medium: 0,
    Strong: 0
  };
  const resumeAvailability = {
    ready: 0,
    draft: 0
  };
  const sectionTotals = {
    Personal: 0,
    Contact: 0,
    Education: 0,
    Skills: 0,
    Brand: 0
  };

  users.forEach((user) => {
    const profile = db.prepare("SELECT * FROM profiles WHERE user_id = ?").get(user.id) || {};
    const metrics = calculateProfileMetrics(profile);
    const resumeStrength = calculateResumeStrength(user.id, profile);
    totalScore += resumeStrength.score;
    buckets[resumeStrength.label] += 1;
    const generatedResume = buildGeneratedResume(user.id);
    if (generatedResume.isReady) {
      resumeAvailability.ready += 1;
    } else {
      resumeAvailability.draft += 1;
    }

    (metrics.sectionCompletion || []).forEach((section) => {
      sectionTotals[section.name] += section.percent;
    });
  });

  const avgScore = users.length ? Math.round(totalScore / users.length) : 0;

  const trendRows = db.prepare(
    `SELECT snapshot_date, ROUND(AVG(score), 0) AS avg_score
     FROM profile_snapshots
     GROUP BY snapshot_date
     ORDER BY snapshot_date DESC
     LIMIT 7`
  ).all();

  const trend = trendRows.reverse().map((row) => ({
    date: row.snapshot_date,
    avgScore: Number(row.avg_score)
  }));

  const avgSectionCompletion = Object.entries(sectionTotals).map(([name, total]) => ({
    name,
    percent: users.length ? Math.round(total / users.length) : 0
  }));
  const dropoff = [...avgSectionCompletion].sort((a, b) => a.percent - b.percent).slice(0, 3);

  return res.json({
    totalUsers: users.length,
    avgScore,
    buckets,
    trend,
    resumeAvailability,
    dropoff
  });
});

app.get("/api/admin/export.csv", authRequired, adminRequired, (req, res) => {
  const users = db.prepare("SELECT id, full_name, email, created_at FROM users WHERE role = 'user'").all();

  const lines = ["Name,Email,Completion,Status,CreatedAt"];

  users.forEach((user) => {
    const profile = db.prepare("SELECT * FROM profiles WHERE user_id = ?").get(user.id) || {};
    const metrics = calculateProfileMetrics(profile);
    const cols = [user.full_name, user.email, `${metrics.score}%`, metrics.status, user.created_at]
      .map((value) => `"${String(value).replace(/"/g, '""')}"`)
      .join(",");
    lines.push(cols);
  });

  res.setHeader("Content-Type", "text/csv");
  res.setHeader("Content-Disposition", "attachment; filename=profile-report.csv");
  return res.send(lines.join("\n"));
});

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ message: "Unexpected server error" });
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Server started at http://localhost:${PORT}`);
    console.log("Default admin login: admin@tracker.com / Admin@123");
  });
}

module.exports = { app, db, calculateProfileMetrics, normalizeProfile };

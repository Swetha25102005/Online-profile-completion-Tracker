const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const fs = require("fs");
const request = require("supertest");

const testDbPath = path.join(__dirname, "test-tracker.db");
process.env.DB_PATH = testDbPath;
process.env.JWT_SECRET = "test-secret";

if (fs.existsSync(testDbPath)) {
  fs.unlinkSync(testDbPath);
}

const { app, db } = require("../server");

let agent;

before(() => {
  agent = request.agent(app);
});

after(() => {
  db.close();
  if (fs.existsSync(testDbPath)) {
    fs.unlinkSync(testDbPath);
  }
});

test("register -> profile update -> me", async () => {
  const register = await agent.post("/api/auth/register").send({
    fullName: "Test User",
    email: "test.user@example.com",
    password: "Password@123"
  });

  assert.equal(register.status, 201);
  assert.equal(register.body.user.email, "test.user@example.com");
  assert.ok(register.body.csrfToken);

  const csrfToken = register.body.csrfToken;
  const update = await agent
    .put("/api/profile")
    .set("x-csrf-token", csrfToken)
    .send({
      first_name: "Test",
      last_name: "User",
      phone: "+1234567890",
      location: "Chennai",
      bio: "Engineer",
      degree: "B.Tech",
      college: "ABC College",
      skills: "Java,MySQL",
      linkedin_url: "https://linkedin.com/in/test-user"
    });

  assert.equal(update.status, 200);
  assert.ok(update.body.metrics.score >= 35);
  assert.ok(Array.isArray(update.body.insights.nextBestActions));
  assert.ok(Array.isArray(update.body.insights.roleSuggestions));
  assert.ok(update.body.insights.roleSuggestions.length >= 1);
  assert.equal(update.body.insights.roleSuggestions[0].title, "Software Developer");
  assert.ok(update.body.insights.careerRecommendations);
  assert.ok(Array.isArray(update.body.insights.careerRecommendations.roles));
  assert.ok(Array.isArray(update.body.insights.careerRecommendations.industries));
  assert.ok(update.body.insights.freshness);
  assert.ok(Array.isArray(update.body.insights.consistencyChecks));

  const me = await agent.get("/api/auth/me");
  assert.equal(me.status, 200);
  assert.equal(me.body.user.fullName, "Test User");
});

test("admin endpoints require admin and return stats", async () => {
  const adminAgent = request.agent(app);

  const login = await adminAgent.post("/api/auth/login").send({
    email: "admin@tracker.com",
    password: "Admin@123"
  });

  assert.equal(login.status, 200);

  const users = await adminAgent.get("/api/admin/users");
  assert.equal(users.status, 200);
  assert.ok(Array.isArray(users.body.users));
  assert.ok(users.body.users[0].engagement);
  assert.ok(typeof users.body.users[0].skillsPreview === "string");
  assert.ok(typeof users.body.users[0].experienceCount === "number");

  const filtered = await adminAgent.get("/api/admin/users?strength=strong");
  assert.equal(filtered.status, 200);
  assert.ok(Array.isArray(filtered.body.users));

  const stats = await adminAgent.get("/api/admin/stats");
  assert.equal(stats.status, 200);
  assert.ok(typeof stats.body.avgScore === "number");
  assert.ok(stats.body.resumeAvailability);
  assert.ok(typeof stats.body.resumeAvailability.ready === "number");
  assert.ok(typeof stats.body.resumeAvailability.draft === "number");
  assert.ok(Array.isArray(stats.body.dropoff));
  assert.ok(Object.hasOwn(stats.body.buckets, "Medium"));
});

test("experience CRUD works for logged in user", async () => {
  const userAgent = request.agent(app);

  const register = await userAgent.post("/api/auth/register").send({
    fullName: "Exp User",
    email: "exp.user@example.com",
    password: "Password@123"
  });
  assert.equal(register.status, 201);
  const csrfToken = register.body.csrfToken;

  const create = await userAgent
    .post("/api/experience")
    .set("x-csrf-token", csrfToken)
    .send({
      role: "Frontend Intern",
      company: "ABC Tech",
      start_date: "2025-01-01",
      end_date: "2025-06-01",
      is_current: false,
      description: "Built internal dashboard modules."
    });
  assert.equal(create.status, 201);
  assert.ok(create.body.experience.id);

  const list = await userAgent.get("/api/experience");
  assert.equal(list.status, 200);
  assert.ok(Array.isArray(list.body.experiences));
  assert.equal(list.body.experiences.length, 1);

  const remove = await userAgent
    .delete(`/api/experience/${create.body.experience.id}`)
    .set("x-csrf-token", csrfToken);
  assert.equal(remove.status, 200);
});

test("projects/certifications/achievements/generated resume/activity APIs work", async () => {
  const userAgent = request.agent(app);
  const register = await userAgent.post("/api/auth/register").send({
    fullName: "Portfolio User",
    email: "portfolio.user@example.com",
    password: "Password@123"
  });
  assert.equal(register.status, 201);
  const csrfToken = register.body.csrfToken;

  const project = await userAgent
    .post("/api/projects")
    .set("x-csrf-token", csrfToken)
    .send({
      title: "Profile Tracker",
      tech_stack: "Node, Express, SQLite",
      github_url: "https://github.com/example/profile-tracker",
      demo_url: "",
      impact: "Reduced profile setup time by 40%."
    });
  assert.equal(project.status, 201);

  const cert = await userAgent
    .post("/api/certifications")
    .set("x-csrf-token", csrfToken)
    .send({
      name: "AWS Cloud Practitioner",
      issuer: "AWS",
      completion_date: "2025-06-01"
    });
  assert.equal(cert.status, 201);

  const achievement = await userAgent
    .post("/api/achievements")
    .set("x-csrf-token", csrfToken)
    .send({
      title: "Hackathon Finalist",
      category: "Hackathon",
      description: "Top 10 out of 500 teams."
    });
  assert.equal(achievement.status, 201);

  const experience = await userAgent
    .post("/api/experience")
    .set("x-csrf-token", csrfToken)
    .send({
      role: "Software Intern",
      company: "ABC Tech",
      start_date: "2025-01-01",
      end_date: "2025-05-01",
      is_current: false,
      description: "Worked on backend APIs and dashboards."
    });
  assert.equal(experience.status, 201);

  const profileUpdate = await userAgent
    .put("/api/profile")
    .set("x-csrf-token", csrfToken)
    .send({
      first_name: "Portfolio",
      last_name: "User",
      phone: "+1234567891",
      location: "Chennai",
      bio: "Full stack developer with strong academic and project background.",
      degree: "B.Tech",
      college: "ABC College",
      skills: "Node.js, Express, SQLite, JavaScript",
      linkedin_url: "https://linkedin.com/in/portfolio-user"
    });
  assert.equal(profileUpdate.status, 200);

  const resume = await userAgent.get("/api/resume");
  assert.equal(resume.status, 200);
  assert.equal(resume.body.resume.isReady, true);
  assert.ok(Array.isArray(resume.body.resume.projects));
  assert.ok(Array.isArray(resume.body.resume.experiences));

  const preferencesUpdate = await userAgent
    .put("/api/resume/preferences")
    .set("x-csrf-token", csrfToken)
    .send({
      template_key: "frontend_specialist",
      target_role: "Frontend Developer",
      branding_summary: "I build responsive UIs with measurable user impact.",
      portfolio_links: "https://portfolio.example.com, https://github.com/example"
    });
  assert.equal(preferencesUpdate.status, 200);

  const preferences = await userAgent.get("/api/resume/preferences");
  assert.equal(preferences.status, 200);
  assert.equal(preferences.body.preferences.template_key, "frontend_specialist");

  const feedbackCreate = await userAgent
    .post("/api/resume/feedback")
    .set("x-csrf-token", csrfToken)
    .send({
      user_id: register.body.user.id,
      reviewer_name: "Peer Reviewer",
      reviewer_role: "Peer",
      rating: 4,
      comment: "Strong content. Add more quantified impact in projects."
    });
  assert.equal(feedbackCreate.status, 201);

  const feedback = await userAgent.get("/api/resume/feedback");
  assert.equal(feedback.status, 200);
  assert.ok(Array.isArray(feedback.body.feedback));
  assert.ok(feedback.body.feedback.length >= 1);

  const activity = await userAgent.get("/api/activity");
  assert.equal(activity.status, 200);
  assert.ok(Array.isArray(activity.body.logs));
  assert.ok(activity.body.logs.length >= 4);

  const profile = await userAgent.get("/api/profile");
  assert.equal(profile.status, 200);
  assert.equal(profile.body.insights.counts.projects, 1);
  assert.equal(profile.body.insights.counts.certifications, 1);
  assert.equal(profile.body.insights.counts.resume, 1);
  assert.ok(profile.body.insights.consistencyChecks.length >= 1);
});

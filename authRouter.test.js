const request = require("supertest");
const jwt = require("jsonwebtoken");
const app = require("./src/service");
const { authRouter } = require("./src/routes/authRouter");
const config = require("./src/config");

const testUser = { name: "pizza diner", email: "reg@test.com", password: "a" };
let testUserAuthToken;

beforeEach(() => {
  authRouter.resetLoginRateLimit();
});

beforeAll(async () => {
  testUser.email = Math.random().toString(36).substring(2, 12) + "@test.com";
  const registerRes = await request(app).post("/api/auth").send(testUser);
  testUserAuthToken = registerRes.body.token;
  expectValidJwt(testUserAuthToken);
});

test("login", async () => {
  const loginRes = await request(app).put("/api/auth").send(testUser);
  expect(loginRes.status).toBe(200);
  expectValidJwt(loginRes.body.token);

  const expectedUser = { ...testUser, roles: [{ role: "diner" }] };
  delete expectedUser.password;
  expect(loginRes.body.user).toMatchObject(expectedUser);
});

test("login with wrong password returns 404", async () => {
  const res = await request(app)
    .put("/api/auth")
    .send({ email: testUser.email, password: "wrongpassword" });
  expect(res.status).toBe(404);
});

test("login with non-existent user returns 404", async () => {
  const res = await request(app)
    .put("/api/auth")
    .send({ email: "doesnotexist_" + Date.now() + "@test.com", password: "pass" });
  expect(res.status).toBe(404);
});

test("logout with valid token", async () => {
  const tempUser = {
    name: "logout tester",
    email: Math.random().toString(36).substring(2, 12) + "@test.com",
    password: "pass",
  };
  const regRes = await request(app).post("/api/auth").send(tempUser);
  const tempToken = regRes.body.token;

  const logoutRes = await request(app)
    .delete("/api/auth")
    .set("Authorization", `Bearer ${tempToken}`);
  expect(logoutRes.status).toBe(200);
  expect(logoutRes.body.message).toBe("logout successful");
});

test("logout without token returns 401", async () => {
  const res = await request(app).delete("/api/auth");
  expect(res.status).toBe(401);
});

test("request with malformed token returns 401", async () => {
  const res = await request(app)
    .delete("/api/auth")
    .set("Authorization", "Bearer not-a-valid-token");
  expect(res.status).toBe(401);
});

test("token verification failure sets user to null and returns 401", async () => {
  const verifySpy = jest.spyOn(jwt, "verify").mockImplementationOnce(() => {
    throw new Error("verification failed");
  });

  const res = await request(app)
    .delete("/api/auth")
    .set("Authorization", `Bearer ${testUserAuthToken}`);

  expect(res.status).toBe(401);
  verifySpy.mockRestore();
});

test("register missing fields returns 400", async () => {
  const resNoEmail = await request(app).post("/api/auth").send({ name: "no-email" });
  expect(resNoEmail.status).toBe(400);

  const resNoPassword = await request(app)
    .post("/api/auth")
    .send({ name: "no-pass", email: "nopass@test.com" });
  expect(resNoPassword.status).toBe(400);

  const resNoName = await request(app)
    .post("/api/auth")
    .send({ email: "noname@test.com", password: "pass" });
  expect(resNoName.status).toBe(400);
});

test("get root welcome message", async () => {
  const res = await request(app).get("/");
  expect(res.status).toBe(200);
  expect(res.body.message).toBe("welcome to JWT Pizza");
  expect(res.body.version).toBeDefined();
});

test("login with missing or empty password returns 400", async () => {
  const resNoPassword = await request(app)
    .put("/api/auth")
    .send({ email: testUser.email });
  expect(resNoPassword.status).toBe(400);

  const resEmptyPassword = await request(app)
    .put("/api/auth")
    .send({ email: testUser.email, password: "" });
  expect(resEmptyPassword.status).toBe(400);

  const resNoEmail = await request(app)
    .put("/api/auth")
    .send({ password: "a" });
  expect(resNoEmail.status).toBe(400);
});

test("issued JWT includes exp claim and HS256 algorithm", async () => {
  const loginRes = await request(app).put("/api/auth").send(testUser);
  expect(loginRes.status).toBe(200);
  const decoded = jwt.decode(loginRes.body.token, { complete: true });
  expect(decoded.header.alg).toBe("HS256");
  expect(decoded.payload.exp).toBeDefined();
  expect(decoded.payload.exp).toBeGreaterThan(decoded.payload.iat);
});

test("alg:none tampered JWT returns 401", async () => {
  const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      id: 1,
      name: "attacker",
      email: "attacker@test.com",
      roles: [{ role: "admin" }],
    }),
  ).toString("base64url");
  const tampered = `${header}.${payload}.`;

  const res = await request(app)
    .get("/api/user/me")
    .set("Authorization", `Bearer ${tampered}`);
  expect(res.status).toBe(401);
});

test("expired JWT returns 401", async () => {
  const expiredToken = jwt.sign(
    { id: 1, name: "expired", email: "expired@test.com", roles: [{ role: "diner" }] },
    process.env.JWT_SECRET || config.jwtSecret,
    { algorithm: "HS256", expiresIn: -10 },
  );
  const verifyRes = await request(app)
    .get("/api/user/me")
    .set("Authorization", `Bearer ${expiredToken}`);
  expect(verifyRes.status).toBe(401);
});

test("login rate limiter blocks after 5 failed attempts", async () => {
  const targetEmail = `ratelimit_${Date.now()}@test.com`;
  for (let i = 0; i < 5; i++) {
    const res = await request(app)
      .put("/api/auth")
      .send({ email: targetEmail, password: `wrong${i}` });
    expect(res.status).toBe(404);
  }
  const blockedRes = await request(app)
    .put("/api/auth")
    .send({ email: targetEmail, password: "wrong5" });
  expect(blockedRes.status).toBe(429);
  expect(blockedRes.headers["retry-after"]).toBeDefined();
});

test("CORS allows allowlisted origin and blocks arbitrary origin", async () => {
  const allowedRes = await request(app)
    .get("/")
    .set("Origin", "https://pizza.smhulme.click");
  expect(allowedRes.headers["access-control-allow-origin"]).toBe("https://pizza.smhulme.click");
  expect(allowedRes.headers["access-control-allow-credentials"]).toBe("true");
  expect(allowedRes.headers.vary).toBe("Origin");

  const evilRes = await request(app)
    .get("/")
    .set("Origin", "https://evil.example");
  expect(evilRes.headers["access-control-allow-origin"]).toBeUndefined();
  expect(evilRes.headers["access-control-allow-credentials"]).toBeUndefined();
  expect(evilRes.headers.vary).toBe("Origin");
});

test("get api docs requires admin and is disabled in production", async () => {
  const unauthRes = await request(app).get("/api/docs");
  expect(unauthRes.status).toBe(401);

  const dinerRes = await request(app)
    .get("/api/docs")
    .set("Authorization", `Bearer ${testUserAuthToken}`);
  expect(dinerRes.status).toBe(403);

  const adminLogin = await request(app)
    .put("/api/auth")
    .send({ email: "a@jwt.com", password: "admin" });
  const adminToken = adminLogin.body.token;

  const adminRes = await request(app)
    .get("/api/docs")
    .set("Authorization", `Bearer ${adminToken}`);
  expect(adminRes.status).toBe(200);
  expect(adminRes.body.endpoints).toBeDefined();
  expect(Array.isArray(adminRes.body.endpoints)).toBe(true);
  expect(adminRes.body.config).toBeUndefined();

  const prevNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    const prodRes = await request(app)
      .get("/api/docs")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(prodRes.status).toBe(404);
  } finally {
    process.env.NODE_ENV = prevNodeEnv;
  }
});

test("unknown endpoint returns 404", async () => {
  const res = await request(app).get("/random-unknown-endpoint");
  expect(res.status).toBe(404);
  expect(res.body.message).toBe("unknown endpoint");
});

function expectValidJwt(potentialJwt) {
  expect(potentialJwt).toMatch(
    /^[a-zA-Z0-9\-_]*\.[a-zA-Z0-9\-_]*\.[a-zA-Z0-9\-_]*$/,
  );
}

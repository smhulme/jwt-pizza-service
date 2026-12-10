const request = require("supertest");
const app = require("./src/service");

let userToken;
let user;

beforeAll(async () => {
  const testUser = {
    name: "user tester",
    email: Math.random().toString(36).substring(2, 12) + "@test.com",
    password: "pass",
  };
  const regRes = await request(app).post("/api/auth").send(testUser);
  userToken = regRes.body.token;
  user = regRes.body.user;
});

test("get current user", async () => {
  const res = await request(app)
    .get("/api/user/me")
    .set("Authorization", `Bearer ${userToken}`);
  expect(res.status).toBe(200);
  expect(res.body.email).toBe(user.email);
});

test("get current user unauthorized without token", async () => {
  const res = await request(app).get("/api/user/me");
  expect(res.status).toBe(401);
});

test("update user email, name, and password", async () => {
  const newName = "Updated Name";
  const newEmail = "updated-" + user.email;
  const newPassword = "newpassword123";

  const res = await request(app)
    .put(`/api/user/${user.id}`)
    .set("Authorization", `Bearer ${userToken}`)
    .send({ name: newName, email: newEmail, password: newPassword });
  expect(res.status).toBe(200);
  expect(res.body.user.email).toBe(newEmail);
  expect(res.body.user.name).toBe(newName);
  expect(res.body.token).toBeDefined();

  // Verify can login with the new password
  const loginRes = await request(app)
    .put("/api/auth")
    .send({ email: newEmail, password: newPassword });
  expect(loginRes.status).toBe(200);
});

test("update user unauthorized for different user as regular diner", async () => {
  const res = await request(app)
    .put(`/api/user/${user.id + 9999}`)
    .set("Authorization", `Bearer ${userToken}`)
    .send({ email: "unauth@test.com" });
  expect(res.status).toBe(403);
});

test("update user unauthorized without token", async () => {
  const res = await request(app)
    .put(`/api/user/${user.id}`)
    .send({ email: "unauth@test.com" });
  expect(res.status).toBe(401);
});

test("admin can update another user", async () => {
  const adminRes = await request(app)
    .put("/api/auth")
    .send({ email: "a@jwt.com", password: "admin" });
  const adminToken = adminRes.body.token;

  const res = await request(app)
    .put(`/api/user/${user.id}`)
    .set("Authorization", `Bearer ${adminToken}`)
    .send({ email: "updated-" + user.email, name: "Admin Renamed User" });
  expect(res.status).toBe(200);
  expect(res.body.user.name).toBe("Admin Renamed User");
});

test("delete user as admin", async () => {
  // 1. Create a throwaway user to delete
  const tempUser = {
    name: "to be deleted",
    email: Math.random().toString(36).substring(2, 12) + "@test.com",
    password: "pass",
  };
  const regRes = await request(app).post("/api/auth").send(tempUser);
  const tempUserId = regRes.body.user.id;

  // 2. Get admin token
  const adminRes = await request(app)
    .put("/api/auth")
    .send({ email: "a@jwt.com", password: "admin" });
  const adminToken = adminRes.body.token;

  // 3. Delete the user
  const deleteRes = await request(app)
    .delete(`/api/user/${tempUserId}`)
    .set("Authorization", `Bearer ${adminToken}`);
  expect(deleteRes.status).toBe(200);
  expect(deleteRes.body.message).toBe("user deleted");

  // 4. Verify user no longer exists
  const loginRes = await request(app)
    .put("/api/auth")
    .send({ email: tempUser.email, password: tempUser.password });
  expect(loginRes.status).toBe(404);
});

test("delete user forbidden for regular diner", async () => {
  const res = await request(app)
    .delete(`/api/user/${user.id}`)
    .set("Authorization", `Bearer ${userToken}`);
  expect(res.status).toBe(403);
});

test("delete user unauthorized without token", async () => {
  const res = await request(app).delete(`/api/user/${user.id}`);
  expect(res.status).toBe(401);
});

test("list users unauthorized without token", async () => {
  const res = await request(app).get("/api/user");
  expect(res.status).toBe(401);
});

test("list users forbidden for regular diner", async () => {
  const res = await request(app)
    .get("/api/user")
    .set("Authorization", `Bearer ${userToken}`);
  expect(res.status).toBe(403);
});

test("list users returns users list with roles", async () => {
  const adminRes = await request(app)
    .put("/api/auth")
    .send({ email: "a@jwt.com", password: "admin" });
  const adminToken = adminRes.body.token;

  const res = await request(app)
    .get("/api/user?page=0&limit=10&name=*")
    .set("Authorization", `Bearer ${adminToken}`);

  expect(res.status).toBe(200);
  expect(Array.isArray(res.body.users)).toBe(true);
  expect(res.body.users.length).toBeGreaterThan(0);
  expect(res.body.users[0]).toHaveProperty("id");
  expect(res.body.users[0]).toHaveProperty("name");
  expect(res.body.users[0]).toHaveProperty("email");
  expect(res.body.users[0]).toHaveProperty("roles");
  expect(res.body.more).toBeDefined();
});

test("list users filters by name", async () => {
  const adminRes = await request(app)
    .put("/api/auth")
    .send({ email: "a@jwt.com", password: "admin" });
  const adminToken = adminRes.body.token;

  const res = await request(app)
    .get("/api/user?name=常用*")
    .set("Authorization", `Bearer ${adminToken}`);

  expect(res.status).toBe(200);
  expect(res.body.users.length).toBeGreaterThan(0);
  expect(res.body.users.every((u) => u.name.includes("常用"))).toBe(true);
});

test("list users paginates with limit and more", async () => {
  const adminRes = await request(app)
    .put("/api/auth")
    .send({ email: "a@jwt.com", password: "admin" });
  const adminToken = adminRes.body.token;

  const res = await request(app)
    .get("/api/user?page=0&limit=1")
    .set("Authorization", `Bearer ${adminToken}`);

  expect(res.status).toBe(200);
  expect(res.body.users.length).toBe(1);
  expect(res.body.more).toBe(true);
});

test("regular diner cannot list users", async () => {
  const res = await request(app)
    .get("/api/user")
    .set("Authorization", `Bearer ${userToken}`);
  expect(res.status).toBe(403);
});

test("list users rejects invalid page or limit and updateUser rejects invalid userId", async () => {
  const adminRes = await request(app)
    .put("/api/auth")
    .send({ email: "a@jwt.com", password: "admin" });
  const adminToken = adminRes.body.token;

  const badPageRes = await request(app)
    .get("/api/user?page=abc")
    .set("Authorization", `Bearer ${adminToken}`);
  expect(badPageRes.status).toBe(400);

  const badLimitRes = await request(app)
    .get("/api/user?limit=bad")
    .set("Authorization", `Bearer ${adminToken}`);
  expect(badLimitRes.status).toBe(400);

  const badIdRes = await request(app)
    .put("/api/user/abc")
    .set("Authorization", `Bearer ${adminToken}`)
    .send({ name: "Invalid" });
  expect(badIdRes.status).toBe(400);
});

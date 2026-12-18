const { test } = require("node:test");
const assert = require("node:assert/strict");

test("the API starts and serves health checks when the database is unavailable", async () => {
  const databasePath = require.resolve("../src/config/database");
  const previousDatabase = require.cache[databasePath];
  const previousPort = process.env.PORT;
  const database = {
    query: async () => {
      throw new Error("database unavailable");
    },
    on: () => {}
  };

  require.cache[databasePath] = {
    id: databasePath,
    filename: databasePath,
    loaded: true,
    exports: database
  };
  process.env.PORT = "0";

  let app;
  try {
    app = require("../src/server");
  } finally {
    if (previousDatabase) {
      require.cache[databasePath] = previousDatabase;
    } else {
      delete require.cache[databasePath];
    }

    if (previousPort === undefined) {
      delete process.env.PORT;
    } else {
      process.env.PORT = previousPort;
    }
  }

  const server = app.startServer();
  try {
    await new Promise((resolve, reject) => {
      server.once("listening", resolve);
      server.once("error", reject);
    });

    const response = await fetch(`http://127.0.0.1:${server.address().port}/health`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: "ok" });
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
});

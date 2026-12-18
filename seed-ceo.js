require("dotenv").config();

const pool = require("./src/config/database");
const { seedCeo } = require("./src/services/ceoAccount");

async function main() {
  try {
    const result = await seedCeo(pool, process.env.CEO_INITIAL_PASSWORD);
    const action = result.created ? "created" : "updated";
    console.log(`CEO account ${action}: ${result.user.email}`);
  } catch (error) {
    console.error("CEO account seed failed:", error.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main();
}

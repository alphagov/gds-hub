import { createRepositories } from "../../repositories/index.js";
import { grantAdmin } from "../../services/admin/member-admin-service.js";
import { ActorError, systemActor } from "../../services/audit/actor.js";
import { runScript } from "./run-script.js";

// npm run grant-admin -- <email>
// Makes someone an admin, so they can manage members at /admin/members. This
// is how the first admin is made in a database that isn't seeded. The change
// is audited as "system:grant_admin". The email is not logged.

const [email] = process.argv.slice(2);

await runScript("grant-admin", async ({ db, logger }) => {
  if (email === undefined || email.trim() === "") {
    throw new Error("usage: npm run grant-admin -- <email>");
  }
  try {
    const result = await grantAdmin(createRepositories(db), email, systemActor("grant_admin"));
    logger.info("grant-admin complete", { result });
  } catch (error) {
    if (error instanceof ActorError) throw new Error("the email address is not valid");
    throw error;
  }
});

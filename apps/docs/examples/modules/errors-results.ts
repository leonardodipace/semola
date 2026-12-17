type User = { id: string; email: string };
const users = new Map<string, User>([["u_1", { id: "u_1", email: "ada@example.com" }]]);

// #region results
import { err, ok } from "semola/errors";

export const findUser = (id: string) => {
  const user = users.get(id);

  if (!user) {
    return err("NotFoundError", `No user with id ${id}`);
  }

  return ok(user);
};

const [error, user] = findUser("u_1");

if (error) {
  console.error(error.type, error.message);
} else {
  console.log(user.email);
}
// #endregion

// #region schema
import { email, int, object, optional, safeParse, string } from "semola/schema";

export const Signup = object({
  email: email(),
  name: string().min(1),
  age: optional(int().min(13)),
});

const result = safeParse(Signup, { email: "ada@", name: "" });
// result.success === false, with one issue per failing field

const jsonSchema = Signup.toJsonSchema();
// #endregion
export { jsonSchema, result };

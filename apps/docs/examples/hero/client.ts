// #region client
import { ApiClient } from "semola/api";
import { createUser, getUser } from "./api.js";

export const client = ApiClient({
  router: { users: { get: getUser, create: createUser } },
  baseUrl: "https://accounts.internal",
});

export const lookup = async (id: string) => {
  const user = await client.users.get({ params: { id } });

  return user.email;
};
// #endregion

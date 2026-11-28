/** The JSON shape every error response has, for typing `res.body` in tests. */
export interface ErrorBody {
  error: {
    code: string;
    message: string;
    issues?: { path: (string | number)[] }[];
  };
}

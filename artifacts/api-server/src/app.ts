import fs from "node:fs";
import path from "node:path";
import express, { type Express } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";

const app: Express = express();

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use(cors());
app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true }));

app.use("/api", router);

const frontendDistCandidates = [
  path.resolve(import.meta.dirname, "../../resume-analyzer/dist/public"),
  path.resolve(import.meta.dirname, "../../../resume-analyzer/dist/public"),
  path.resolve(process.cwd(), "artifacts/resume-analyzer/dist/public"),
  path.resolve(process.cwd(), "../resume-analyzer/dist/public"),
];

const staticDir = frontendDistCandidates.find((dir) =>
  fs.existsSync(path.join(dir, "index.html")),
);

if (staticDir) {
  app.use(express.static(staticDir));
  app.get(/^(?!\/api(?:\/|$)).*/, (_req, res) => {
    res.sendFile(path.join(staticDir, "index.html"));
  });
}

export default app;

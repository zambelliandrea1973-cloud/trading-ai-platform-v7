import express, { type Express } from "express";

export function installRequestBodyParsers(app: Express): void {
  // Native results and continuous broadcasts carry candle histories. Keep the
  // larger limit scoped to these device routes; all other JSON keeps its limit.
  // The broadcast client caps its UTF-8 batch below this limit.
  app.use([
    "/api/broker/mt5/outbound/result",
    "/api/broker/mt5/outbound/market-feed",
    "/api/broker/mt4/outbound/result",
  ], express.json({ limit: "2mb" }));
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
}

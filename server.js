import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { z } from "zod";

const widgetHtml = readFileSync("public/widget.html", "utf8");
const PORT = 8787;
const MCP_PATH = "/mcp";

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: {
      accept: "application/json",
    },
  });

  if (!res.ok) {
    throw new Error(`Fetch failed: ${res.status}`);
  }

  return res.json();
}

async function getCryptoMarkets(sortBy = "market_cap_desc", timeframe = "24h", limit = 10) {
  const priceChangeMap = {
    "24h": "24h",
    "7d": "7d",
    "30d": "30d",
  };

  const priceChange = priceChangeMap[timeframe] || "24h";

  const url =
    `https://api.coingecko.com/api/v3/coins/markets` +
    `?vs_currency=usd` +
    `&order=${encodeURIComponent(sortBy)}` +
    `&per_page=${encodeURIComponent(String(limit))}` +
    `&page=1` +
    `&sparkline=false` +
    `&price_change_percentage=${encodeURIComponent(priceChange)}`;

  const rows = await fetchJson(url);

  const items = (rows || []).map((coin) => ({
    id: coin.id,
    symbol: coin.symbol?.toUpperCase() || "",
    name: coin.name,
    image: coin.image,
    current_price: coin.current_price,
    market_cap: coin.market_cap,
    total_volume: coin.total_volume,
    price_change_percentage_24h: coin.price_change_percentage_24h,
    price_change_percentage_7d_in_currency: coin.price_change_percentage_7d_in_currency,
    price_change_percentage_30d_in_currency: coin.price_change_percentage_30d_in_currency,
    market_cap_rank: coin.market_cap_rank,
  }));

  return {
    sortBy,
    timeframe,
    limit,
    items,
    availableSorts: [
      { value: "market_cap_desc", label: "Market Cap" },
      { value: "volume_desc", label: "Volume" },
      { value: "id_asc", label: "Name" },
    ],
    availableTimeframes: [
      { value: "24h", label: "24H" },
      { value: "7d", label: "7D" },
      { value: "30d", label: "30D" },
    ],
    availableLimits: [10, 25, 50],
  };
}

function createAppServer() {
  const server = new McpServer({
    name: "crypto-market-monitor",
    version: "1.0.0",
  });

  server.registerResource(
    "widget",
    "ui://widget/main.html",
    {},
    async () => ({
      contents: [
        {
          uri: "ui://widget/main.html",
          mimeType: "text/html+skybridge",
          text: widgetHtml,
          _meta: {
            "openai/widgetPrefersBorder": true,
          },
        },
      ],
    })
  );

  server.registerTool(
    "get_crypto_markets",
    {
      title: "Get crypto markets",
      description:
        "Get live cryptocurrency market data by price movement, trading volume, market cap, and timeframe.",
      inputSchema: {
        sortBy: z.enum(["market_cap_desc", "volume_desc", "id_asc"]).default("market_cap_desc"),
        timeframe: z.enum(["24h", "7d", "30d"]).default("24h"),
        limit: z.coerce.number().min(1).max(50).default(10),
      },
      _meta: {
        "openai/outputTemplate": "ui://widget/main.html",
        "openai/toolInvocation/invoking": "Loading crypto markets",
        "openai/toolInvocation/invoked": "Crypto markets loaded",
      },
    },
    async (args) => {
      const sortBy = args?.sortBy || "market_cap_desc";
      const timeframe = args?.timeframe || "24h";
      const limit = Number(args?.limit || 10);

      const result = await getCryptoMarkets(sortBy, timeframe, limit);

      return {
        content: [
          {
            type: "text",
            text: `Showing ${result.limit} crypto assets sorted by ${result.sortBy} with ${result.timeframe} price movement.`,
          },
        ],
        structuredContent: result,
      };
    }
  );

  return server;
}

const httpServer = createServer(async (req, res) => {
  if (!req.url) {
    res.writeHead(400).end("Missing URL");
    return;
  }

  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

  if ((req.method === "GET" || req.method === "HEAD") && url.pathname === "/") {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(req.method === "HEAD" ? "" : "Athena MCP server is running");
    return;
}

  if (req.method === "OPTIONS" && url.pathname === MCP_PATH) {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "content-type, mcp-session-id",
      "Access-Control-Expose-Headers": "Mcp-Session-Id",
    });
    res.end();
    return;
  }

  if (url.pathname === MCP_PATH && req.method && ["GET", "POST", "DELETE"].includes(req.method)) {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Expose-Headers", "Mcp-Session-Id");

    const server = createAppServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    res.on("close", () => {
      transport.close();
      server.close();
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch (error) {
      console.error("Error handling MCP request:", error);
      if (!res.headersSent) {
        res.writeHead(500).end("Internal server error");
      }
    }
    return;
  }

  res.writeHead(404).end("Not Found");
});

httpServer.listen(PORT, () => {
  console.log(`Running on http://localhost:${PORT}${MCP_PATH}`);
});
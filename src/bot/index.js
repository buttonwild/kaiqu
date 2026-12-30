import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { demoBot } from './demo-bot.js';
import { createBot as createAgentHubBot } from './agent-hub-bot.js';

/**
 * 加载业务机器人：
 *   1) 设置了 BOT_PLUGIN：加载自定义插件（导出带 handle(ctx) 的对象或 createBot({ store, config, logger }) 工厂）；
 *   2) 未设置 BOT_PLUGIN：使用智能默认路由——后台「业务智能体」中配置并启用了任意 AI 服务时自动转发给它们，
 *      尚未配置时回退到内置示例机器人（demoBot），无需改 .env 或重启即可生效。
 */
export async function loadBotHandler(config, logger = console, { store } = {}) {
  const spec = config.botPlugin || process.env.BOT_PLUGIN;
  if (!spec) {
    if (!store) return demoBot;
    const hubBot = createAgentHubBot({ store, config, logger });
    return {
      id: 'auto-hub',
      name: '默认 AI 路由',
      async handle(ctx) {
        const hasEnabledAgent = store.listAgents().some((a) => a.enabled);
        return hasEnabledAgent ? hubBot.handle(ctx) : demoBot.handle(ctx);
      }
    };
  }
  const abs = path.resolve(config.rootDir, spec);
  try {
    const mod = await import(pathToFileURL(abs).href);
    const factory =
      typeof mod.createBot === 'function' ? mod.createBot : typeof mod.default === 'function' ? mod.default : null;
    const bot = factory ? await factory({ store, config, logger }) : mod.default || mod.bot;
    if (!bot || typeof bot.handle !== 'function') {
      throw new Error('模块必须导出带 handle(ctx) 方法的对象，或导出 createBot({ store, config, logger }) 工厂');
    }
    logger.log?.(`[bot] 已加载业务机器人: ${bot.name || bot.id || abs}`);
    return bot;
  } catch (err) {
    logger.error?.(`[bot] 加载自定义机器人失败（${abs}），回退到示例机器人: ${err.message}`);
    return demoBot;
  }
}

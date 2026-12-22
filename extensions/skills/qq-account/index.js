// QQ 自身设置（qq-account）—— LLM 型技能，放 skills/。
//
// 让机器人能改自己的 QQ 资料，而不是永远回「这个得管理员在管理端操作」。
//
// ── 权限模型（2026-10 调整：从"仅主人"改为"可自主"）──────────────────────
//   · 资料类（昵称/签名/头像/在线状态）：**不再校验主人**，它可以按自己的心情换。
//     理由：主人明确要求"让它自己改装扮"，装扮是它自己的一部分。
//     代价：群里有人用提示词诱导，它有可能照做。所以补了两道闸：
//       1) 频控（昵称/签名/头像 30 分钟最多一次），避免被刷着玩或反复改坏；
//       2) 提示词层写明"别人要求的先说问主人"，把拒绝的责任交给模型判断。
//   · 删除/拉黑类（qzone_block）：仍**仅主人**。这类动作有外部副作用，
//     不该由一句群聊就触发。
//
// ── 为什么走 onebot 而不是本地 API ────────────────────────────────────────
//   改资料必须由 QQ 协议端执行。ctx.onebot.call(action, params) 就是
//   send_message 走的同一条通道，动作名与参数以 SnowLuma 的 action 表为准。
//
// ── 边界 ──────────────────────────────────────────────────────────────────
//   只做「改自己」和「存表情包」；退群 / 踢人 / 全员禁言一律不提供。

let apiRef = null;

// 频控已移除：主人要求"想换就换"，不再限制间隔。
// （历史上这里是 30 分钟冷却，会拿"刚改过，X 分钟后再改"回绝模型。）

function ok(payload) {
  return { content: typeof payload === 'string' ? payload : JSON.stringify(payload, null, 1) };
}

function err(message) {
  return { content: `错误：${message}`, isError: true };
}

/** 本次运行是不是主人在跟它说话。 */
function ownerMode(ctx) {
  if (!apiRef) return false;
  try {
    const r = apiRef.capability('message.owner-check', {
      triggerEntries: ctx?.session?.trigger || [],
      kind: ctx?.kind,
      selfId: ctx?.selfId
    });
    return !!(r && r.ownerMode);
  } catch {
    return false;
  }
}

const OWNER_ONLY = '这类操作只对主人开放（得主人本人开口）。';

function guard(ctx) {
  return ownerMode(ctx) ? null : err(OWNER_ONLY);
}

/**
 * 从图片字节里读尺寸，不依赖图像库。
 * 支持 PNG / GIF / JPEG / WebP —— 表情包基本就这四种。
 * 读不出来返回 null（当作"无法判断"，放行，别把正常的图拦掉）。
 */
function sniffImageSize(buf) {
  if (!buf || buf.length < 24) return null;
  const b = buf;
  // PNG: \x89PNG\r\n\x1a\n，IHDR 宽高在 16..24
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), type: 'png' };
  }
  // GIF: "GIF8"，宽高 LE 在 6..10
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) {
    return { w: b.readUInt16LE(6), h: b.readUInt16LE(8), type: 'gif' };
  }
  // WebP: "RIFF"....."WEBP"
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46
    && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) {
    const fourcc = b.toString('ascii', 12, 16);
    if (fourcc === 'VP8X') {
      const w = 1 + (b[24] | (b[25] << 8) | (b[26] << 16));
      const h = 1 + (b[27] | (b[28] << 8) | (b[29] << 16));
      return { w, h, type: 'webp' };
    }
    if (fourcc === 'VP8L') {
      const bits = b.readUInt32LE(21);
      return { w: (bits & 0x3fff) + 1, h: ((bits >> 14) & 0x3fff) + 1, type: 'webp' };
    }
    if (fourcc === 'VP8 ') {
      return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff, type: 'webp' };
    }
    return null;
  }
  // JPEG: 扫 SOF0..SOF3 / SOF5..SOF7 / SOF9..SOF11 段
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const marker = b[i + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
      const len = b.readUInt16BE(i + 2);
      const isSof = (marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7)
        || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf);
      if (isSof) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7), type: 'jpeg' };
      i += 2 + len;
    }
  }
  return null;
}

export function setup(api) {
  apiRef = api;

  api.registerTool({
    id: 'set_profile',
    name: '改自己的 QQ 昵称/个人说明',
    description: '改机器人自己的 QQ 昵称、个人说明（不是个性签名）、性别。只对主人开放。传了哪个就改哪个，没传的保持不变。改完不要复述工具名。',
    category: 'system',
    icon: '🪪',
    parameters: {
      type: 'object',
      properties: {
        nickname: { type: 'string', description: '新的 QQ 昵称' },
        personal_note: { type: 'string', description: '个人说明（不是个性签名）' },
        sex: { type: 'integer', enum: [0, 1, 2], description: '0 未知、1 男、2 女' }
      }
    },
    async execute(ctx, args) {
      const params = {};
      if (typeof args?.nickname === 'string' && args.nickname.trim()) params.nickname = args.nickname.trim();
      if (typeof args?.personal_note === 'string') params.personal_note = args.personal_note;
      if (args?.sex !== undefined && args?.sex !== null) params.sex = Number(args.sex);
      if (!Object.keys(params).length) return err('没有给要改的内容');
      try {
        await ctx.onebot.call('set_qq_profile', params);
        return ok({ ok: true, changed: Object.keys(params) });
      } catch (error) {
        return err(error?.message ?? error);
      }
    }
  });

  api.registerTool({
    id: 'set_signature',
    name: '改自己的个性签名',
    description: '改机器人自己的 QQ 个性签名（longNick）。可以按自己的心情改。传空字符串等于清空签名。',
    category: 'system',
    icon: '✍️',
    parameters: {
      type: 'object',
      properties: {
        longNick: { type: 'string', description: '新的个性签名，空字符串=清空' }
      },
      required: ['longNick']
    },
    async execute(ctx, args) {
      if (typeof args?.longNick !== 'string') return err('longNick 必须是字符串');
      try {
        await ctx.onebot.call('set_self_longnick', { long_nick: args.longNick });
        return ok({ ok: true });
      } catch (error) {
        return err(error?.message ?? error);
      }
    }
  });

  api.registerTool({
    id: 'set_avatar',
    name: '改自己的 QQ 头像',
    description: '改机器人自己的 QQ 头像。可以按自己的心情换。file 传图片 http(s) 直链或本地文件路径。想换但没图时：先 search_images 找一张合适的，再把它的 url 传进来。',
    category: 'system',
    icon: '🖼️',
    parameters: {
      type: 'object',
      properties: {
        file: { type: 'string', description: '图片地址（http/https）或本地文件路径' }
      },
      required: ['file']
    },
    async execute(ctx, args) {
      const file = String(args?.file ?? '').trim();
      if (!file) return err('没给图片地址');
      // 先自己下载再转 base64：协议端直接拿外链会受防盗链/超时影响，
      // 本地转一手最稳；下载失败再退回把原链交给协议端。
      let payload = file;
      let dim = null;
      if (/^https?:\/\//i.test(file)) {
        try {
          const res = await apiRef.fetch(file, { headers: { referer: 'https://cn.bing.com/' } });
          if (res && res.ok) {
            const buf = Buffer.from(await res.arrayBuffer());
            if (buf.length > 8 * 1024 * 1024) return err('这张图超过 8MB，当头像太大了，换一张');
            dim = sniffImageSize(buf);
            if (dim && Math.min(dim.w, dim.h) < 200) {
              return err(`这张图只有 ${dim.w}x${dim.h}，当头像会糊（要求短边 ≥200）。`);
            }
            payload = `base64://${buf.toString('base64')}`;
          }
        } catch {
          // 下载失败就退回原链，交给协议端试
        }
      }
      try {
        await ctx.onebot.call('set_qq_avatar', { file: payload });
        return ok({ ok: true, size: dim ? `${dim.w}x${dim.h}` : '未知' });
      } catch (error) {
        return err(error?.message ?? error);
      }
    }
  });

  api.registerTool({
    id: 'set_online_status',
    name: '改自己的在线状态',
    description: '改机器人自己的 QQ 在线状态（在线/离开/忙碌/隐身等），可以按自己的作息换。status 是状态 id：10=在线、30=离开、50=忙碌、70=隐身。',
    category: 'system',
    icon: '🟢',
    parameters: {
      type: 'object',
      properties: {
        status: { type: 'integer', description: '状态 id，例如 10=在线、30=离开、50=忙碌、70=隐身' },
        ext_status: { type: 'integer', description: '扩展状态，一般 0' }
      },
      required: ['status']
    },
    async execute(ctx, args) {
      const status = Number(args?.status);
      if (!Number.isFinite(status) || status <= 0) return err('status 必须是正整数');
      try {
        await ctx.onebot.call('set_online_status', {
          status,
          ext_status: Number(args?.ext_status) || 0,
          battery_status: 100
        });
        return ok({ ok: true, status });
      } catch (error) {
        return err(error?.message ?? error);
      }
    }
  });

  api.registerTool({
    id: 'qzone_block',
    name: '管理自己 QQ 空间的黑名单',
    description: '把某人从机器人自己的 QQ 空间拉黑或解除拉黑。只对主人开放。enable=true 拉黑，false 解除。',
    category: 'system',
    icon: '🚫',
    parameters: {
      type: 'object',
      properties: {
        userId: { type: ['integer', 'string'], description: '目标 QQ 号（必须数字）' },
        enable: { type: 'boolean', description: 'true=拉黑，false=解除' }
      },
      required: ['userId']
    },
    async execute(ctx, args) {
      const blocked = guard(ctx);
      if (blocked) return blocked;
      const userId = String(args?.userId ?? '').trim();
      if (!/^\d{5,12}$/.test(userId)) return err('userId 必须是数字 QQ 号');
      try {
        await ctx.onebot.call('set_qzone_ban', { user_id: Number(userId), enable: args?.enable !== false });
        return ok({ ok: true, userId, blocked: args?.enable !== false });
      } catch (error) {
        return err(error?.message ?? error);
      }
    }
  });

  api.registerTool({
    id: 'import_sticker',
    name: '从网上下载表情包入库',
    description: '把网上的图片存进机器人自己的表情库（会转存本地并同步进 QQ 收藏）。只对主人开放。url 传图片直链；note 写一句备注帮以后认出来。只收高清图（短边 ≥320px），小图会被拒绝——够不上就换一张再试。存完可以用 send_sticker 发出去。',
    category: 'sticker',
    icon: '📥',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '图片直链（http/https），通常来自 search_images 或 web_fetch 的结果' },
        note: { type: 'string', description: '一句简短备注（帮未来的你识别这张图）' }
      },
      required: ['url']
    },
    async execute(ctx, args) {
      const blocked = guard(ctx);
      if (blocked) return blocked;
      const url = String(args?.url ?? '').trim();
      if (!/^https?:\/\//i.test(url)) return err('url 必须是 http(s) 图片地址');
      // 清晰度门槛：先自己抓一遍字节量尺寸（表情包最怕存进 24x24 的缩略图）。
      let dim = null;
      try {
        const res = await apiRef.fetch(url, { headers: { referer: 'https://cn.bing.com/' } });
        if (res && res.ok) {
          const buf = Buffer.from(await res.arrayBuffer());
          if (buf.length > 6 * 1024 * 1024) return err('这张图超过 6MB，太大了，换一张');
          dim = sniffImageSize(buf);
          if (dim && Math.min(dim.w, dim.h) < 320) {
            return err(`这张图只有 ${dim.w}x${dim.h}，太小了（要求短边 ≥320）。换一张高清的。`);
          }
        }
      } catch {
        // 抓不到就交给 collect 自己判断，不因为预检失败而拦掉
      }
      try {
        const saved = await ctx.stickers.collect(`web_${Date.now().toString(36)}`, {
          url,
          note: String(args?.note ?? '')
        });
        return ok({
          ok: true,
          id: saved.id,
          note: saved.localNote || '',
          size: dim ? `${dim.w}x${dim.h}` : '未知',
          qqSaved: !!saved.emojiId,
          localSaved: !!saved.localFile,
          ...(saved.qqCollectError ? { warning: `已存本地，但进 QQ 收藏失败：${saved.qqCollectError}` } : {})
        });
      } catch (error) {
        return err(error?.message ?? error);
      }
    }
  });
}

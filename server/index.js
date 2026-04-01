const express = require('express');
const cors = require('cors');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');

const app = express();
const PORT = process.env.PORT || 3002;

app.use(cors());
app.use(express.json());

const TMP_ROOT = path.join(__dirname, 'tmp', 'requests');

function ensureDir(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

ensureDir(TMP_ROOT);

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const requestId = req.requestId || randomUUID();
    req.requestId = requestId;
    const dir = path.join(TMP_ROOT, requestId);
    ensureDir(dir);
    cb(null, dir);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname || '');
    cb(null, `${Date.now()}-${Math.random().toString(16).slice(2)}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: {
    files: 10,
    fileSize: 5 * 1024 * 1024,
  },
  fileFilter: (req, file, cb) => {
    if (!file.mimetype.startsWith('image/')) {
      return cb(new Error('仅支持图片文件'));
    }
    cb(null, true);
  },
});

app.get('/api/health', (req, res) => {
  res.json({ ok: true });
});

app.post('/api/upload', upload.array('images', 10), (req, res) => {
  try {
    const files = req.files || [];
    if (files.length < 5) {
      return res.status(400).json({ error: '至少需要上传 5 张图片' });
    }
    const requestId = req.requestId || randomUUID();
    return res.json({
      requestId,
      imageCount: files.length,
      constraints: { min: 5, max: 10 },
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: '上传失败' });
  }
});

app.post('/api/analyze', (req, res) => {
  const { requestId, tone = '真诚', pace = '慢热' } = req.body || {};
  if (!requestId) {
    return res.status(400).json({ error: '缺少 requestId' });
  }

  const dir = path.join(TMP_ROOT, requestId);
  const cleanup = () => {
    fs.rm(dir, { recursive: true, force: true }, () => {});
  };

  const buildDegradeResult = () => ({
    confidence: '低',
    对方风格摘要:
      '由于当前无法从图片中稳定提取可用信息，我将提供通用但礼貌的聊天切入建议。请以对方公开分享的内容为依据，随时尊重对方的意愿与边界。',
    兴趣点: [],
    可聊话题: [
      { 话题: '最近你最想分享的一个小事', 理由: '从公开动态切入，轻量且不涉及敏感推断。' },
      { 话题: '你近期在做的一个兴趣/爱好', 理由: '用“兴趣导向”的方式更自然，也更容易继续聊下去。' },
    ],
    开场白: [
      {
        语气: tone,
        消息内容: '我刷到你最近的动态，想礼貌地跟你聊聊。你最近最想分享的一个小事是什么呀？',
        适用场景: '第一次私聊、希望轻量切入',
      },
      {
        语气: tone,
        消息内容: '看你发的内容挺有自己节奏的。你最近在忙些什么，或者最期待的一个小计划是什么？',
        适用场景: '对方愿意聊，但不想太直接',
      },
    ],
    礼貌步骤: [
      {
        步骤标题: '确认是否方便聊天',
        建议话术: '最近还好吗？现在方便聊几句吗？如果不方便也没关系，等你方便再说。',
        目的: '降低打扰与压力，尊重边界。',
      },
      {
        步骤标题: '从对方公开信息切入',
        建议话术: '我注意到你公开分享的一点内容，想听你多讲两句。你当时为什么会想到发这个呀？',
        目的: '基于对方公开内容展开，减少突兀感。',
      },
    ],
    追问问题: [
      '你当时是怎么开始关注/喜欢这个的？',
      '如果下次再做类似的事，你更想怎么安排？',
      '你更喜欢把这类内容当作记录，还是更偏向分享给朋友看？',
    ],
    避免事项: [
      '不要进行面相/外貌特征识别或推断。',
      '不要推断身份与敏感属性（如年龄段、性取向、宗教、健康等）。',
      '不要强迫对方回复或持续追问隐私。',
    ],
    合规提示:
      '仅基于公开内容给出友好沟通建议；如对方表现出不适或不愿继续，请立即停止联系。',
  });

  const run = async () => {
    // 环境变量：避免把 key 写进代码（兼容 DOUBAO_* 与历史拼写 DOUDAO_*）
    const apiKey =
      process.env.DOUBAO_API_KEY || process.env.DOUDAO_API_KEY;
    const apiUrl =
      process.env.DOUBAO_API_URL ||
      process.env.DOUDAO_API_URL ||
      'https://ark.cn-beijing.volces.com/api/v3/chat/completions';
    const model =
      process.env.DOUBAO_MODEL ||
      process.env.DOUDAO_MODEL ||
      'doubao-seed-1.6-thinking';

    if (!apiKey) {
      // 前端依赖接口返回成功结构展示，因此这里走降级结果而不是直接 503
      const degraded = buildDegradeResult();
      degraded.对方风格摘要 =
        '由于当前未配置豆包 API Key（请设置环境变量 DOUBAO_API_KEY），暂时无法调用模型生成个性化分析。先提供通用但礼貌的聊天切入建议。';
      return degraded;
    }

    if (!fs.existsSync(dir)) {
      return buildDegradeResult();
    }

    const files = fs
      .readdirSync(dir)
      .filter((n) => n.toLowerCase().match(/\.(png|jpe?g|webp|gif|bmp)$/));
    if (!files.length) {
      return buildDegradeResult();
    }

    // 为了不依赖外网可访问的静态文件地址，这里默认把图片转成 base64 data URL
    // （生产环境建议评估请求大小/性能，必要时改为“上传到对象存储/临时 URL”。）
    const images = files.map((filename) => {
      const filePath = path.join(dir, filename);
      const buf = fs.readFileSync(filePath);
      const base64 = buf.toString('base64');
      const ext = path.extname(filename).toLowerCase();
      const mime =
        ext === '.png'
          ? 'image/png'
          : ext === '.webp'
            ? 'image/webp'
            : ext === '.gif'
              ? 'image/gif'
              : ext === '.bmp'
                ? 'image/bmp'
                : 'image/jpeg';

      return {
        type: 'image_url',
        image_url: { url: `data:${mime};base64,${base64}` },
      };
    });

    const systemPrompt =
      '你是一个合规的聊天建议助手。用户将提供对方公开朋友圈截图（可能包含人脸），你必须严格遵守：1）禁止识别/推断面相或外貌特征（包括五官、脸型、颜值、体态等）。2）禁止推断真实身份与敏感属性（包括但不限于：真实姓名、手机号、年龄段、性取向、宗教、政治立场、健康状况、性生活等）。3）只能基于截图中的文字表达、主题与兴趣信息，提炼可聊话题与聊天切入建议。4）禁止输出保证性结论或将推测当事实。5）只输出合法 JSON，不要输出任何额外解释文字。';

    // 指定输出结构与字段名（必须与前端渲染一致）
    const userText =
      '请从以下图片中提炼对方的兴趣表达与交流偏好，并生成：可聊话题（条数可变）、开场白（条数可变，且语气符合用户选择）、礼貌步骤（加联系方式前）、追问问题（条数可变）、避免事项与合规提示。注意：不要触及禁止内容（面相/外貌、身份、敏感属性）。\n\n' +
      `用户选择：沟通语气=${tone}，节奏=${pace}。\n` +
      '输出 JSON 字段必须包含：confidence, 对方风格摘要, 兴趣点, 可聊话题(数组元素含{话题,理由}), 开场白(数组元素含{语气,消息内容,适用场景}), 礼貌步骤(数组元素含{步骤标题,建议话术,目的}), 追问问题(数组), 避免事项(数组), 合规提示(字符串)。';

    // 对“多模态输入格式”采用 OpenAI 兼容风格（messages.content: [ {type:image_url...}, {type:text...} ]）
    const body = {
      model,
      messages: [
        { role: 'system', content: systemPrompt },
        {
          role: 'user',
          content: [...images, { type: 'text', text: userText }],
        },
      ],
      temperature: 0.6,
      stream: false,
      // max_tokens 字段可能因接口而异；尽量不做强依赖
    };

    const resp = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
    });

    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      console.error('Doubao API error:', resp.status, text);
      return buildDegradeResult();
    }

    const json = await resp.json().catch(() => null);

    const extractText = (obj) => {
      if (!obj) return null;
      const t1 = obj?.choices?.[0]?.message?.content;
      if (typeof t1 === 'string') return t1;
      const t2 = obj?.output_text || obj?.output || obj?.data?.output_text;
      if (typeof t2 === 'string') return t2;
      return null;
    };

    const contentText = extractText(json);
    if (!contentText) {
      return buildDegradeResult();
    }

    const extractJson = (s) => {
      if (typeof s !== 'string') return null;
      const first = s.indexOf('{');
      const last = s.lastIndexOf('}');
      if (first === -1 || last === -1 || last <= first) return null;
      const candidate = s.slice(first, last + 1);
      try {
        return JSON.parse(candidate);
      } catch (e) {
        return null;
      }
    };

    const parsed = extractJson(contentText) || (typeof json === 'object' ? json : null);
    if (!parsed || typeof parsed !== 'object') {
      return buildDegradeResult();
    }

    // 简单的合规关键词兜底（生产建议替换为更强的规则/模型辅助）
    const forbiddenHints = [
      '五官',
      '脸型',
      '颜值',
      '体态',
      '长相',
      '面相',
      '年龄',
      '年龄段',
      '性取向',
      '宗教',
      '政治立场',
      '健康',
      '性生活',
      '姓名',
      '手机号',
      '微信',
      'qq',
      '住址',
      '公司',
      '职业',
    ];

    const dump = JSON.stringify(parsed);
    if (forbiddenHints.some((k) => dump.includes(k))) {
      return buildDegradeResult();
    }

    // 规范返回：data 外层与前端一致
    return parsed;
  };

  run()
    .then((data) => res.json({ data }))
    .catch((e) => {
      console.error(e);
      return res.json({ data: buildDegradeResult() });
    })
    .finally(() => cleanup());
});

// 同源提供 H5 静态页，使 fetch('/api/...') 与页面同域
app.use(express.static(path.join(__dirname, '..', 'web')));

app.listen(PORT, '127.0.0.1', () => {
  console.log(`Server listening on http://127.0.0.1:${PORT}`);
});


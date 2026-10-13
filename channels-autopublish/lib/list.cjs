const { evalMain, frameSrc } = require('./rawcdp.cjs');

/** 每条作品独立读取描述、发表时间和指标，避免跨行配对。 */
async function readPosts(cdp) {
  return evalMain(cdp, String.raw`(() => {
    const frame = ${frameSrc('micro/content/post/list')};
    const d = frame && frame.contentDocument;
    if (!d) return { ready: false, total: null, items: [] };
    const text = d.body.innerText;
    const total = (text.match(/视频\s*[（(](\d+)[)）]/) || [])[1] || null;
    const rows = [...d.querySelectorAll('.post-feed-item')];
    const items = rows.map(row => {
      const title = row.querySelector('.post-title');
      const scheduled = row.querySelector('.effective-time');
      const lines = row.innerText.split('\n').map(line => line.trim()).filter(Boolean);
      return {
        desc: title ? (title.innerText || '').trim() : null,
        when: scheduled ? (scheduled.innerText || '').trim()
          : lines.find(line => /^\d{4}年\d{1,2}月\d{1,2}日 \d{1,2}:\d{2}$/.test(line)) || null,
        nums: lines.filter(line => /^\d+$/.test(line)),
      };
    });
    return { ready: text.includes('视频管理') && (rows.length > 0 || total === '0'), total, items };
  })()`);
}

module.exports = { readPosts };

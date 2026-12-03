/**
 * Shine On Digital 课程报名 — 接收 /register/ 页面提交的资料
 *
 * Google Drive：Company / Shine on Digital / 课程报名 Registration /
 *   - 资料写进 Sheet「课程报名 Registration 2026」
 *       分页「课程报名 Registration」：一位学员一行
 *       同一次报名的学员共用一个报名编号；应付金额、转账单、处理状态只写在第 1 位（联系人）那一行
 *   - 银行转账单存进文件夹「Bank Slips 银行转账单」
 *
 * 部署步骤见 apps-script/README.md
 */

const SHEET_ID = '1pPwhuKpCNG1wmw9vk_pIYFk21Q_kPKlxXjLCk-FJVjk';   // 课程报名 Registration 2026
const FOLDER_ID = '1ErgYyjw08BTia7DecjBr94jzlwvcF5vo';             // Bank Slips 银行转账单
const SHEET_NAME = '课程报名 Registration';
const COURSE_SHEET = '课程设定 Courses';   // 在这个分页改课程、日期、价钱
const MAX_PEOPLE = 50;
const MAX_BYTES = 8 * 1024 * 1024; // 8MB
const ALLOWED = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf'];
const HEADERS = ['提交时间', '报名编号', '第几位', '姓名', '联系号码', '公司名称', '行业', '电邮',
  '课程', '上课日期', '报名人数', '应付金额 (RM)', '银行转账单', '备注', '处理状态'];

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    const d = JSON.parse(e.postData.contents);

    // 防垃圾：隐藏栏位被填了就当机器人
    if (d.website) return json({ ok: true, id: 'SKIP' });

    const required = ['name', 'company', 'phone', 'industry'];
    for (const k of required) {
      if (!d[k] || String(d[k]).trim().length < 2) return json({ ok: false, error: 'missing_' + k });
    }
    if (!d.courses || !d.courses.length) return json({ ok: false, error: 'missing_course' });
    if (!d.file || !d.file.data) return json({ ok: false, error: 'missing_file' });

    const mime = String(d.file.type || '').toLowerCase();
    if (ALLOWED.indexOf(mime) === -1) return json({ ok: false, error: 'bad_file_type' });
    const bytes = Utilities.base64Decode(d.file.data);
    if (bytes.length > MAX_BYTES) return json({ ok: false, error: 'file_too_large' });

    const ss = SpreadsheetApp.openById(SHEET_ID);
    const sh = tab(ss, SHEET_NAME, HEADERS);

    const tz = Session.getScriptTimeZone() || 'Asia/Kuala_Lumpur';
    const now = new Date();
    const props = PropertiesService.getScriptProperties();          // 报名流水号（每次报名 +1，不会因为多行而跳号）
    const seq = (Number(props.getProperty('seq')) || 0) + 1;
    props.setProperty('seq', String(seq));
    const id = 'REG-' + Utilities.formatDate(now, tz, 'yyMMdd') + '-' + String(seq).padStart(3, '0');

    const folder = DriveApp.getFolderById(FOLDER_ID);
    const ext = (String(d.file.name || '').match(/\.[a-z0-9]{2,5}$/i) || [''])[0];
    const safeName = clean(d.name).replace(/[\\\/:*?"<>|]/g, '').slice(0, 40);
    const blob = Utilities.newBlob(bytes, mime, id + ' ' + safeName + ext);
    const file = folder.createFile(blob);

    // 第 1 位是联系人，后面是其他学员
    const others = (Array.isArray(d.others) ? d.others : []).slice(0, MAX_PEOPLE - 1);
    const everyone = [{ name: d.name, phone: d.phone, company: d.company }].concat(others);
    const rows = everyone.map((p, i) => {
      const first = i === 0;   // 第 1 位 = 联系人：付款资料只写在这一行
      return [now, id, i + 1, clean(p.name), asText(p.phone), clean(p.company),
        first ? clean(d.industry) : '', first ? clean(d.email) : '',
        clean(d.courseText), clean(d.dateText), everyone.length,
        first ? (Number(d.amount) || '') : '', first ? file.getUrl() : '', first ? clean(d.note) : '',
        first ? '待核对' : ''];
    });
    sh.getRange(sh.getLastRow() + 1, 1, rows.length, HEADERS.length).setValues(rows);

    return json({ ok: true, id: id });
  } catch (err) {
    console.error(err);
    return json({ ok: false, error: 'server' });
  } finally {
    try { lock.releaseLock(); } catch (x) {}
  }
}

// 报名页打开时读 ?courses=1 —— 课程、日期、价钱从分页「课程设定 Courses」来
function doGet(e) {
  if (e && e.parameter && e.parameter.courses) {
    try { return json({ ok: true, courses: readCourses() }); }
    catch (err) { console.error(err); return json({ ok: false, error: 'server' }); }
  }
  return json({ ok: true, service: 'shineondigital-register' });
}

// 一个日期一行：课程名称 | 说明 | 上课日期 | 已额满 | 1 人价钱 | 2 人以上每人价钱 | 开放报名
function readCourses() {
  const sh = SpreadsheetApp.openById(SHEET_ID).getSheetByName(COURSE_SHEET);
  if (!sh || sh.getLastRow() < 2) return [];
  const range = sh.getRange(2, 1, sh.getLastRow() - 1, 7);
  const vals = range.getValues(), text = range.getDisplayValues();
  const list = [], byName = {};
  vals.forEach((v, r) => {
    const name = text[r][0].trim(), date = text[r][2].trim();
    if (!name || !date || v[6] !== true) return;          // 没勾「开放报名」就不显示
    let c = byName[name];
    if (!c) {
      const price = num(v[4]);
      c = byName[name] = { id: 'c' + (list.length + 1), name: name, note: text[r][1].trim(),
        dates: [], price: price, groupPrice: num(v[5]) || price, maxPax: MAX_PEOPLE };
      list.push(c);
    }
    c.dates.push({ label: date, full: v[3] === true });
  });
  return list.filter(c => c.price > 0);
}

function num(v) { return Number(String(v).replace(/[^0-9.]/g, '')) || 0; }

// 防止公式注入（以 = + - @ 开头的内容在 Sheet 里会被当公式）
function clean(v) {
  let s = String(v == null ? '' : v).trim().slice(0, 300);
  if (/^[=+\-@]/.test(s)) s = "'" + s;
  return s;
}

// 找分页，没有就建立（含标题行）
function tab(ss, name, headers) {
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.appendRow(headers);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, headers.length).setFontWeight('bold');
  }
  return sh;
}

// 电话号码保持文字格式（开头的 0 / + 不会被 Sheet 吃掉）
function asText(v) {
  const s = String(v == null ? '' : v).trim().slice(0, 40);
  return s ? "'" + s : '';
}

function json(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

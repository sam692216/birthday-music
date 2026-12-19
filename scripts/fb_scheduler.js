const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

function parseArgs(argv) {
  const args = {
    handbook: path.resolve(__dirname, '..', '1203_1230_FB社群貼文手冊.md'),
    baseDir: path.resolve(__dirname, '..'),
    userDataDir: path.resolve(__dirname, '..', 'chrome_profile'),
    from: null,
    to: null,
    time: '06:00',
    year: 2026,
    cdp: null,
    dryRun: false,
    inspect: false,
    force: false,
    loginOnly: false,
  };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    const v = argv[i + 1];
    if (k === '--handbook' && v) { args.handbook = path.resolve(v); i++; }
    else if (k === '--base-dir' && v) { args.baseDir = path.resolve(v); i++; }
    else if (k === '--profile' && v) { args.userDataDir = path.resolve(v); i++; }
    else if (k === '--from' && v) { args.from = v; i++; }
    else if (k === '--to' && v) { args.to = v; i++; }
    else if (k === '--time' && v) { args.time = v; i++; }
    else if (k === '--year' && v) { args.year = parseInt(v, 10); i++; }
    else if (k === '--cdp' && v) { args.cdp = v; i++; }
    else if (k === '--dry-run') { args.dryRun = true; }
    else if (k === '--inspect') { args.inspect = true; }
    else if (k === '--force') { args.force = true; }
    else if (k === '--login') { args.loginOnly = true; }
  }
  return args;
}

function parseHandbook(mdPath, baseDir, year) {
  const md = fs.readFileSync(mdPath, 'utf8');
  const regex = /^##\s+(\d+)月(\d+)日（(\d{4})）[^\r\n]*[\r\n]+[\s\S]*?```text\r?\n([\s\S]*?)\r?\n```/gm;
  const items = [];
  let match;
  while ((match = regex.exec(md)) !== null) {
    const month = parseInt(match[1], 10);
    const day = parseInt(match[2], 10);
    const mmdd = match[3];
    const content = match[4].trim();
    const yearCardPath = path.join(baseDir, String(year), mmdd, 'birthday-card.png');
    const rootCardPath = path.join(baseDir, mmdd, 'birthday-card.png');
    const imagePath = fs.existsSync(yearCardPath) ? yearCardPath : rootCardPath;
    items.push({
      year,
      month,
      day,
      mmdd,
      dateLabel: `${month}月${day}日`,
      content,
      imagePath,
      imageExists: fs.existsSync(imagePath),
    });
  }
  return items;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function getWeekOffsetForDate(year, month, day) {
  const now = new Date();
  const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const currentSunday = new Date(todayMidnight);
  currentSunday.setDate(todayMidnight.getDate() - todayMidnight.getDay());

  const targetDate = new Date(year, month - 1, day);
  const targetSunday = new Date(targetDate);
  targetSunday.setDate(targetDate.getDate() - targetDate.getDay());

  const diffDays = Math.round((targetSunday.getTime() - currentSunday.getTime()) / (1000 * 60 * 60 * 24));
  return Math.round(diffDays / 7);
}

async function inspectCalendar(page) {
  console.log('Current URL:', page.url());
  const info = await page.evaluate(() => {
    const bodyText = document.body.innerText.slice(0, 600);
    const headers = [...document.querySelectorAll('[role="columnheader"], th, h2, span')]
      .map(el => el.innerText?.trim())
      .filter(t => t && (t.includes('週') || t.includes('上午') || t.includes('12月')))
      .slice(0, 30);
    const buttons = [...document.querySelectorAll('[role="button"], button')]
      .map(el => ({
        text: el.innerText?.trim().slice(0, 40),
        aria: el.getAttribute('aria-label'),
        rect: el.getBoundingClientRect()
      }))
      .filter(b => b.rect.width > 0 && b.rect.height > 0 && (b.text || b.aria))
      .slice(0, 40);
    return { bodyText, headers, buttons };
  });
  console.log(JSON.stringify(info, null, 2));
}

async function clickCalendarSlot(page, item, targetTime) {
  const weekOffset = getWeekOffsetForDate(item.year, item.month, item.day);
  const calendarUrl = `https://www.facebook.com/professional_dashboard/content_calendar/?time_offset=${weekOffset}`;
  console.log(`▶ 前往行事曆週次 time_offset=${weekOffset} (${item.dateLabel} ${targetTime})...`);
  await page.goto(calendarUrl, { waitUntil: 'domcontentloaded' });
  await sleep(4000);

  // 檢查是否已經排程過該日（透過頁面內是否已出現該日的生日快樂標題或圖片）
  const alreadyScheduled = await page.evaluate((dateLabel) => {
    const text = document.body.innerText || '';
    return text.includes(`${dateLabel}壽星`) || text.includes(`${dateLabel} 壽星`);
  }, item.dateLabel);

  if (alreadyScheduled) {
    return { status: 'ALREADY_EXISTS' };
  }

  // 步驟 A: 先找到左側時間軸標籤並捲動到可視範圍中央
  const scrollResult = await page.evaluate(({ targetTime }) => {
    const targetHour = parseInt(targetTime.split(':')[0], 10);
    const isPM = targetHour >= 12;
    const hour12 = targetHour === 0 ? 12 : (targetHour > 12 ? targetHour - 12 : targetHour);
    const ampm = isPM ? '下午' : '上午';
    const timePatterns = [
      `${hour12} ${ampm}`,
      `${hour12}${ampm}`,
      `${ampm}${hour12}時`,
      `${ampm} ${hour12}時`,
      `${hour12} ${isPM ? 'PM' : 'AM'}`,
    ];

    const allEls = [...document.querySelectorAll('div, span')];
    for (const el of allEls) {
      if (el.children.length > 0) continue;
      const txt = (el.innerText || '').trim();
      if (!txt || txt.length > 15) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || r.left > 450) continue;
      if (timePatterns.some(p => txt === p)) {
        el.scrollIntoView({ block: 'center', inline: 'nearest' });
        return { found: true, matchedText: txt };
      }
    }
    return { found: false };
  }, { targetTime });

  if (!scrollResult.found) {
    throw new Error(`找不到時間軸標籤 (${targetTime})`);
  }
  await sleep(600);

  // 步驟 B: 捲動後重新量測目標日期欄位 X 與時間列 Y 座標
  const coords = await page.evaluate(({ month, day, matchedTimeText }) => {
    const dayOfWeek = new Date(2026, month - 1, day).getDay(); // 0=Sun..6=Sat
    const weekdayNames = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'];
    const targetWeekday = weekdayNames[dayOfWeek];

    const allEls = [...document.querySelectorAll('div, span, th')];
    let colRect = null;

    for (const el of allEls) {
      const txt = (el.innerText || '').trim();
      if (!txt || txt.length > 30) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 40 || r.height < 15 || r.top < 50 || r.top > 300) continue;
      if (txt.includes(targetWeekday) && (txt.includes(String(day)) || txt.includes(`${month}/${day}`))) {
        colRect = r;
        break;
      }
    }

    if (!colRect) {
      for (const el of allEls) {
        const txt = (el.innerText || '').trim();
        const r = el.getBoundingClientRect();
        if (r.width < 40 || r.height < 15 || r.top < 50 || r.top > 300) continue;
        if (txt === targetWeekday || txt.startsWith(targetWeekday)) {
          colRect = r;
          break;
        }
      }
    }

    let rowRect = null;
    for (const el of allEls) {
      if (el.children.length > 0) continue;
      const txt = (el.innerText || '').trim();
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || r.left > 450) continue;
      if (txt === matchedTimeText) {
        rowRect = r;
        break;
      }
    }

    return {
      colRect: colRect ? { left: colRect.left, width: colRect.width, top: colRect.top } : null,
      rowRect: rowRect ? { top: rowRect.top, height: rowRect.height, left: rowRect.left } : null,
      targetWeekday,
    };
  }, { month: item.month, day: item.day, matchedTimeText: scrollResult.matchedText });

  if (!coords.colRect || !coords.rowRect) {
    throw new Error(`無法定位行事曆座標 (col=${JSON.stringify(coords.colRect)}, row=${JSON.stringify(coords.rowRect)})`);
  }

  const clickX = Math.round(coords.colRect.left + coords.colRect.width / 2);
  const clickY = Math.round(coords.rowRect.top + coords.rowRect.height / 2 + 35);
  console.log(`   定位到 ${coords.targetWeekday} (${item.dateLabel}) ${targetTime} 座標: (${clickX}, ${clickY})`);

  await page.mouse.move(clickX, clickY);
  await sleep(600);
  await page.mouse.click(clickX, clickY);
  await sleep(2000);

  // 在彈窗點擊「發佈」（若第一次點擊沒開出彈窗，稍等並微調向下重試一次；若仍未開出則直接前往 /post/create）
  let postBtn = page.locator('[role="dialog"]').getByText('發佈', { exact: true }).first();
  if (!(await postBtn.isVisible().catch(() => false))) {
    await sleep(1500);
    await page.mouse.click(clickX, clickY + 15);
    await sleep(2000);
  }
  if (!(await postBtn.isVisible().catch(() => false))) {
    console.log('   行事曆格子未開啟彈窗，直接前往 /post/create...');
    await page.goto('https://www.facebook.com/post/create', { waitUntil: 'domcontentloaded' });
    await sleep(3000);
    return { status: 'OPENED_CREATE' };
  }
  await postBtn.click();
  await sleep(3000);
  return { status: 'OPENED_CREATE' };
}

async function fillAndSchedulePost(page, item, targetTime) {
  await page.waitForURL(/facebook\.com\/post\/create/, { timeout: 15000, waitUntil: 'domcontentloaded' });
  await sleep(2500);

  // 步驟 1: 先上傳圖卡（此時頁面未捲動，「新增相片/影片」就在畫面上方正中央）
  console.log(`   1/3 上傳圖卡: ${path.basename(item.imagePath)}...`);
  const addPhotoBtn = page.getByText(/新增相片/).first();
  if (await addPhotoBtn.count() > 0) {
    await addPhotoBtn.scrollIntoViewIfNeeded();
    const [fileChooser] = await Promise.all([
      page.waitForEvent('filechooser', { timeout: 10000 }),
      addPhotoBtn.click(),
    ]);
    await fileChooser.setFiles(item.imagePath);
  } else {
    const fileInputs = page.locator('input[type="file"]');
    const cnt = await fileInputs.count();
    console.log(`   找到 ${cnt} 個 file input，嘗試最後一個...`);
    await fileInputs.last().setInputFiles(item.imagePath);
  }

  // 等待「已上傳的影音內容」或「已新增的相片內容」出現，確保圖片真的上傳完成
  console.log('   等待圖片上傳與預覽載入...');
  await page.getByText(/已上傳的影音內容|已新增的相片內容/).first().waitFor({ state: 'visible', timeout: 20000 });
  await sleep(2000);

  // 步驟 2: 輸入貼文文字
  console.log('   2/3 填入貼文文案...');
  const editor = page.locator('div[role="textbox"][contenteditable="true"]').first();
  await editor.waitFor({ state: 'visible', timeout: 10000 });
  await editor.click();
  await sleep(400);
  await page.keyboard.insertText(item.content);
  await sleep(1500);

  // 步驟 3: 點擊「設定貼文發佈時間」/「排定貼文發佈時間」/「排程」
  console.log('   3/3 點擊「排程 / 設定貼文發佈時間」...');
  const scheduleBtn = page.locator('[role="button"]:has-text("設定貼文發佈時間"), button:has-text("設定貼文發佈時間"), [role="button"]:has-text("排定貼文發佈時間"), button:has-text("排定貼文發佈時間"), [role="button"]:has-text("排程"), button:has-text("排程")').last();
  await scheduleBtn.waitFor({ state: 'visible', timeout: 10000 });
  await scheduleBtn.click();
  await sleep(2000);

  // 若已經跳回行事曆或出現「排程中」，就不需要處理彈窗
  const isScheduling = page.url().includes('content_calendar') || await page.getByText('排程中').first().isVisible().catch(() => false);
  const scheduleDialog = page.locator('[role="dialog"]:has-text("排程選項")').last();
  const hasScheduleModal = !isScheduling && await scheduleDialog.locator('input').first().isVisible().catch(() => false);

  if (hasScheduleModal) {
    const targetDateStr = `${item.year}年${item.month}月${item.day}日`;
    console.log(`   偵測到「排程選項」彈窗，設定為 ${targetDateStr} ${targetTime}...`);

    const inputs = scheduleDialog.locator('input');
    const dateInput = inputs.nth(0);
    const timeInput = inputs.nth(1);

    await dateInput.click({ force: true });
    await sleep(300);
    await page.keyboard.press('Control+A');
    await page.keyboard.type(targetDateStr, { delay: 30 });
    await page.keyboard.press('Tab');
    await sleep(500);

    await timeInput.click({ force: true });
    await sleep(300);
    await page.keyboard.press('Control+A');
    await page.keyboard.type(targetTime, { delay: 30 });
    await page.keyboard.press('Tab');
    await sleep(500);

    const doneBtn = scheduleDialog.getByText('完成', { exact: true }).last();
    await doneBtn.waitFor({ state: 'visible', timeout: 5000 });
    await doneBtn.click();
    await sleep(1500);

    // 點擊完成後，再點擊主畫面的「排程 / 設定貼文發佈時間 / 發佈」確認送出按鈕
    const confirmBtn = page.locator('[role="button"]:has-text("設定貼文發佈時間"), button:has-text("設定貼文發佈時間"), [role="button"]:has-text("排定貼文發佈時間"), button:has-text("排定貼文發佈時間"), [role="button"]:has-text("排程"), button:has-text("排程"), [role="button"]:has-text("發佈"), button:has-text("發佈")').last();
    await confirmBtn.waitFor({ state: 'visible', timeout: 10000 });
    await confirmBtn.click();
  }

  // 等待「排程中」結束或跳離建立頁面
  try {
    await Promise.race([
      page.waitForURL(url => !url.toString().includes('/post/create'), { timeout: 30000 }),
      (async () => {
        await sleep(3000);
        await page.getByText('排程中').first().waitFor({ state: 'hidden', timeout: 25000 }).catch(() => {});
      })()
    ]);
  } catch {}
  await sleep(2500);
}

async function main() {
  const args = parseArgs(process.argv);
  if (!fs.existsSync(args.handbook)) {
    console.error(`❌ 找不到手冊檔案: ${args.handbook}`);
    process.exit(1);
  }

  const allItems = parseHandbook(args.handbook, args.baseDir, args.year);
  const filtered = allItems.filter(it => {
    if (args.from && it.mmdd < args.from) return false;
    if (args.to && it.mmdd > args.to) return false;
    return true;
  });

  if (filtered.length === 0) {
    console.error('❌ 沒有符合日期區間的貼文資料。');
    process.exit(1);
  }

  console.log(`📋 共解析出 ${filtered.length} 篇待排程貼文 (${filtered[0].mmdd} ~ ${filtered[filtered.length - 1].mmdd})，目標時間：${args.time}`);
  const missing = filtered.filter(it => !it.imageExists);
  if (missing.length > 0) {
    console.error('❌ 以下日期缺少 birthday-card.png：', missing.map(m => m.mmdd).join(', '));
    process.exit(1);
  }
  console.log('✅ 所有目標日期的文案與圖卡檔案皆齊全！');

  if (args.dryRun) {
    for (const it of filtered) {
      console.log(`  [DRY-RUN] ${it.mmdd} (${it.dateLabel}) weekOffset=${getWeekOffsetForDate(it.year, it.month, it.day)} | img=${it.imagePath}`);
    }
    return;
  }

  let browser = null;
  let context = null;
  let ownContext = false;

  if (args.cdp) {
    try {
      browser = await chromium.connectOverCDP(args.cdp);
      context = browser.contexts()[0];
    } catch (err) {
      console.error(`❌ 無法連線至 Chrome (${args.cdp})：${err.message}`);
      process.exit(1);
    }
  } else {
    console.log(`🚀 啟動自動化專用 Chrome (Profile: ${args.userDataDir})...`);
    fs.mkdirSync(args.userDataDir, { recursive: true });
    context = await chromium.launchPersistentContext(args.userDataDir, {
      channel: 'chrome',
      headless: false,
      viewport: null,
      args: ['--start-maximized', '--disable-blink-features=AutomationControlled'],
    });
    ownContext = true;
  }

  if (!context) {
    console.error('❌ 找不到開啟中的 Chrome 分頁。');
    process.exit(1);
  }

  let page = context.pages().find(p => p.url().includes('facebook.com')) || context.pages()[0] || await context.newPage();
  await page.goto('https://www.facebook.com/professional_dashboard/content_calendar/', { waitUntil: 'domcontentloaded' });
  await sleep(3000);
  await page.bringToFront();

  if (args.loginOnly) {
    console.log('🔐 已開啟自動化專用 Chrome！請在視窗中登入 Facebook，看到「內容規劃工具」畫面後直接關閉 Chrome 視窗即可。');
    await new Promise(resolve => context.on('close', resolve));
    console.log('✅ Chrome 已關閉，登入狀態已保存！');
    return;
  }

  if (page.url().includes('login') || page.url().includes('checkpoint')) {
    console.log('\n🔐 偵測到尚未登入 Facebook！');
    console.log('👉 請直接在剛開啟的 Chrome 視窗中登入您的 Facebook 帳號（含雙重驗證）。');
    console.log('⏳ 登入完成並進入「內容規劃工具」後，程式將自動繼續執行（最多等待 5 分鐘）...\n');
    await page.waitForURL(/professional_dashboard\/content_calendar/, { timeout: 300000 });
    await sleep(3000);
    console.log('✅ 登入成功！已記住登入狀態，下次無需再登入。\n');
  }

  if (args.inspect) {
    await inspectCalendar(page);
    if (ownContext) await context.close();
    return;
  }

  const screenshotDir = path.join(args.baseDir, 'scripts', 'error_screenshots');
  fs.mkdirSync(screenshotDir, { recursive: true });

  for (let i = 0; i < filtered.length; i++) {
    const item = filtered[i];
    console.log(`\n================================================`);
    console.log(`📅 [${i + 1}/${filtered.length}] 處理 ${item.dateLabel} (${item.mmdd}) ${args.time}`);
    console.log(`================================================`);

    try {
      const slotRes = await clickCalendarSlot(page, item, args.time);
      if (slotRes.status === 'ALREADY_EXISTS' && !args.force) {
        console.log(`⏭️ 偵測到 ${item.dateLabel} 已有排程貼文，自動跳過（如需強制重複排程請加 --force）。`);
        continue;
      }
      await fillAndSchedulePost(page, item, args.time);
      console.log(`✅ ${item.dateLabel} (${item.mmdd}) 已成功排程於 ${args.time}！`);
    } catch (err) {
      const errShot = path.join(screenshotDir, `error_${item.mmdd}.png`);
      await page.screenshot({ path: errShot }).catch(() => {});
      console.error(`❌ ${item.dateLabel} 排程失敗：${err.message}`);
      console.error(`📸 已儲存現場截圖：${errShot}`);
      if (ownContext) await context.close();
      process.exit(1);
    }
  }

  console.log('\n🎉 全部指定日期排程任務完成！');
  if (ownContext) await context.close();
}

main();

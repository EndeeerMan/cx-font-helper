document.addEventListener('DOMContentLoaded',async()=>{
  const report = {};
  const out=document.createElement('pre');
  out.id='report';
  document.body.append(out);
  out.dataset.stage='initial';
  try {
    const entry=await prepareFace(TEST_FONT);
    const source=Array.from(entry.coverage,cp=>String.fromCodePoint(cp)).join('');
    const normal='单选题阶线微化学文学数学物理生物英语课程工程管理运动健康计算机现代社会价值研究传统思维安全文化实践生理信息技术经济基础概率统计知识科技艺术中华人民法治概论思想哲学历史高等函数导数方程向量矩阵变化企业关系教育市场环境世界生命信号处理语言电路综合考试测试完形填空判断简答以下说法正确错误的是关于系统结构数据设计软件建筑材料机械电气自动控制图形国家责任义务活动业务方法学习标准规模模型分析认识发展影响方向制度实际财政指标分类统计对错';
    const codes=[...source];
    entry.identify(new Set([codes[0]]));
    const first=entry.map.get(codes[0]);
    if (entry.map.size!==1 || !first?.reliable) throw Error('first glyph failed');
    entry.identify(new Set(source+normal));
    report.incremental=entry.map.get(codes[0])===first && entry.map.size===codes.length;
    const guesses=codes.map(ch=>entry.map.get(ch));
    // Outline results need not have the bitmap matcher's gap or ink fields.
    const method=g=>g?.method==='outline' ? 'outline' :
      [g?.gap,g?.jointGap,g?.miss,g?.coarse,g?.ink].every(Number.isFinite) ? 'gray' : 'unknown';
    report.glyphs=codes.map((ch,i)=>{
      const g=guesses[i];
      const info=method(g)==='gray' ? [g.gap.toFixed(3),g.jointGap.toFixed(3)] : [];
      return [ch,g?.ch,method(g),g?.reliable,...info].join(' ');
    });
    report.outline=guesses.filter(g=>method(g)==='outline').length;
    report.gray=guesses.filter(g=>method(g)==='gray').length;
    if (EXPECTED_METHOD && (codes.length!==14 || report[EXPECTED_METHOD]!==14))
      throw Error('expected 14 matches via '+EXPECTED_METHOD);
    report.ordinary=new Set(normal).size;
    report.unchanged=[...normal].every(ch=>!entry.map.has(ch));
    if (!report.incremental || !report.unchanged || guesses.map(g=>g?.ch).join('')!==EXPECTED ||
        !guesses.every(g=>g?.reliable && method(g)!=='unknown')) throw Error('incorrect glyphs or cache');
    if (EXPECTED_METHOD==='outline') {
      out.dataset.stage='mixed';
      const mixed=await prepareFace(MIXED_FONT);
      mixed.identify(new Set(codes));
      report.mixed=codes.map(ch=>method(mixed.map.get(ch)));
      if (!codes.every((ch,i)=>report.mixed[i]===(i===0?'gray':'outline') &&
          mixed.map.get(ch)?.reliable && mixed.map.get(ch).ch===EXPECTED[i]))
        throw Error('expected one gray fallback alongside 13 outline matches');
    }
    out.dataset.stage='page';
    await checkPage({source,normal,report});
    if (EXPECTED_METHOD==='outline') {
      out.dataset.stage='woff';
      const woff=await prepareFace(WOFF_FONT);
      woff.identify(new Set(codes));
      report.woff=codes.every((ch,i)=>woff.map.get(ch)?.method==='outline' &&
        woff.map.get(ch).ch===EXPECTED[i]);
      if (!report.woff) throw Error('WOFF 1.0 did not preserve the 14 outline matches');
    }
    report.pass=true;
  } catch(e) {
    report.error=String(e)+' '+e.stack?.split('\n').slice(0,4).join('\n');
  }
  delete out.dataset.stage;
  out.textContent=JSON.stringify(report);
});

async function checkPage({source,normal,report}) {
  const tests = [];
  const assert = (ok,name) => {
    if (!ok) throw Error('case failed: ' + name);
    tests.push(name);
  };
  report.cases = tests;
  report.requests = 0;
  const check = async (title,option,expected) => {
    if (!OCS_FIXTURE_RUNNERS) return;
    report.requests += await verifyRequests(title,option,{...expected,forbidden:source});
  };
  const mark = '〔待核字〕';
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const ready = async (el, state='done') => {
    // Headless virtual time can advance while the outline index is unpacking.
    for(let i=0;i<400;i++) {
      if (el.getAttribute('data-cx-font-fix')===state) return;
      await wait(15);
    }
    throw Error('expected ' + state + ', got ' + el.getAttribute('data-cx-font-fix'));
  };
  const root=document.querySelector('main');
  const question=text=>{
    const el=document.createElement('div');
    el.className='TiMu font-cxsecret';
    el.textContent=text;root.append(el);return el;
  };
  const el=question(normal+' / '+source);
  const unaffected = document.createElement('div'); unaffected.textContent=source;root.append(unaffected);
  const unrelated=document.createElement('style');
  unrelated.textContent='.font-cxsecret{font-weight:normal}';
  document.head.append(unrelated);
  startRelease(new URL('https://mooc1.chaoxing.com/mycourse/studentstudy'));
  await wait(20);
  assert(el.classList.contains('font-cxsecret') && !document.querySelector('[data-cx-font-fix]'),'outside route untouched');
  startRelease(new URL('https://mooc1.chaoxing.com/mooc-ans/work/doHomeWorkNew'));
  await wait(30);
  assert(el.getAttribute('data-cx-font-fix')==='pending' && !el.classList.contains('font-cxsecret'),'reserve class before late font');
  const earlyTitle=question('T '+source[1]);
  const earlyOpt=question('A '+source[0]);
  await Promise.resolve();
  assert(earlyTitle.textContent==='T '+mark && earlyOpt.textContent==='A '+mark,'no raw glyphs before font arrives');
  await check(earlyTitle,earlyOpt,{titleText:'T '+mark, optionText:'A '+mark});
  // The hidden input belongs to this question, outside the encrypted title.
  // Keep both labels and the intervening body in the very same text node.
  let serial=0;
  const chapter=(type,label,nested=false)=>{
    const item=document.createElement('div');
    item.className='TiMu';
    item.innerHTML='<div class="Zy_TItle"><div class="clearfix"></div></div>' +
      '<input type="hidden" id="answertype'+(++serial)+'" value="'+type+'">' +
      '<ul><li class="before-after"><a class="after font-cxsecret"></a></li></ul>';
    const title=item.querySelector('.clearfix'), option=item.querySelector('.after');
    const owner=nested ? title.appendChild(document.createElement('span')) : title;
    owner.classList.add('font-cxsecret');
    owner.textContent=label+'向量'+source[1]+label;
    option.textContent=label;
    root.append(item);
    return {title,owner,option,label};
  };
  const labels=[chapter(0,'【单选题】'),chapter(1,'【多选题】',true),chapter(2,'【填空题】'),
    chapter(3,'【判断题】',true),chapter(7,'【计算题】')];
  const conflict=chapter(0,'【判断题】'), unknown=chapter(0,'【单'+source[1]+'题】');
  const maskedLabel='【'+mark.repeat(3)+'】', maskedBody=mark.repeat(3)+maskedLabel;
  const split=chapter(0,'【单选题】');
  split.title.innerHTML=' 2、【<span>单</span><b>选题】</b>'+mark;
  split.option.textContent=maskedLabel;
  const late=chapter(0,'【单选题】',true);
  const lateItem=late.title.closest('.TiMu'), typeInput=lateItem.querySelector('input');
  typeInput.remove();
  const afterImage=chapter(0,'【单选题】');
  afterImage.title.prepend(document.createElement('img'));
  await Promise.resolve();
  for (const {title,option,label} of labels) {
    assert(title.textContent===label+maskedBody && option.textContent===maskedLabel,
      'only the first type-matched chapter label survives before font arrival: '+label);
  }
  assert(conflict.title.textContent===maskedLabel+maskedBody,'a contradictory question type does not protect a label');
  assert(unknown.title.textContent===maskedLabel+maskedBody,'never infer a partially encoded label from the input');
  assert(split.title.textContent===' 2、【单选题】'+mark && split.option.textContent===maskedLabel,
    'split header keeps pre-existing markers in the body and option intact');
  assert(afterImage.title.textContent===maskedLabel+maskedBody,'a label after a picture is part of the body');
  assert(late.title.textContent===maskedLabel+maskedBody,'missing type leaves the title unconfirmed');
  lateItem.append(typeInput);
  await Promise.resolve();
  assert(late.title.textContent===late.label+maskedBody,'late type input rechecks only the original prefix');
  // Let the helper's own preview mutations settle before each independent edit.
  const typeId=typeInput.id;
  await wait(10);
  typeInput.removeAttribute('id');
  await wait(10);
  assert(late.title.textContent===maskedLabel+maskedBody,'removing the type identifier invalidates the prefix');
  typeInput.id=typeId;
  await wait(10);
  assert(late.title.textContent===late.label+maskedBody,'assigning a type identifier rechecks the prefix');
  const heading=late.title.parentElement;
  heading.classList.remove('Zy_TItle');
  await wait(10);
  assert(late.title.textContent===maskedLabel+maskedBody,'a former heading loses the prefix exemption');
  heading.classList.add('Zy_TItle');
  await wait(10);
  assert(late.title.textContent===late.label+maskedBody,'a restored heading rechecks the prefix');
  const firstTitle=document.createElement('div');
  firstTitle.className='clearfix';
  heading.prepend(firstTitle);
  await wait(10);
  assert(late.title.textContent===maskedLabel+maskedBody,'only the first heading can keep a prefix');
  firstTitle.remove();
  await wait(10);
  assert(late.title.textContent===late.label+maskedBody,'removing an earlier heading rechecks the remaining one');
  typeInput.value='1';
  await Promise.resolve();
  assert(late.title.textContent===maskedLabel+maskedBody,'changing the question type invalidates the prefix');
  const single=labels[0];
  await check(single.title,single.option,{titleText:maskedBody,optionText:maskedLabel});
  await check(single.title,single.option,{titleText:maskedBody,optionText:maskedLabel,formula:true});
  const copied=earlyOpt.cloneNode(true);
  root.append(copied);
  earlyTitle.firstChild.querySelector('[data-cx-readable]').firstChild.data='T '+source[2];
  const style=document.createElement('style');
  const rule=data=>'.dummy{background-image:url("data:image/png;base64,AAAA")} @font-face{font-family:"font-cxsecret";src:url("data:application/font-ttf;charset=utf-8;base64,'+data+'") format("truetype");} .font-cxsecret,.font-cxsecret a{font-family:font-cxsecret!important}';
  style.textContent=rule(TEST_FONT);
  document.head.append(style);
  const opt=document.createElement('li');opt.className='font-cxsecret before-after';
  opt.innerHTML='<span class="before">A</span><a class="after"></a><input type="checkbox" checked><textarea>test</textarea>';
  const anchor=opt.querySelector('.after'), box=opt.querySelector('input'), memo=opt.querySelector('textarea');
  const text=document.createTextNode(source);
  anchor.append(text);
  memo.value=source;
  let calls=0;
  anchor.addEventListener('fixture-signal',()=>calls++);
  root.append(opt);
  const fleeting=question(source);fleeting.remove();
  await Promise.resolve();
  assert(!root.querySelector('.font-cxsecret'),'OCS selector empty after first observer turn');
  assert(el.textContent===normal+' / '+mark.repeat([...source].length) && anchor.textContent===mark.repeat([...source].length),'only covered glyphs masked during preparation');
  await ready(el);await ready(opt);
  for (const {owner,title,option,label} of [...labels,conflict]) {
    await ready(owner);
    assert(title.textContent===label+'向量'+EXPECTED[1]+label && option.textContent===label,
      'font arrival restores the chapter body and option: '+label);
  }
  const recoveredLabel='【单'+EXPECTED[1]+'题】';
  assert(unknown.title.textContent===recoveredLabel+'向量'+EXPECTED[1]+recoveredLabel,
    'the actual decoded glyph wins over the question type');
  single.owner.classList.add('font-cxsecret');
  await Promise.resolve();
  assert(single.title.textContent===single.label+'向量'+EXPECTED[1]+single.label &&
    !single.title.querySelector('[data-cx-preview]'),'repeated processing keeps the decoded title and both labels');
  assert(earlyTitle.textContent==='T '+EXPECTED[2],'edit while waiting survives');
  assert(copied.textContent==='A '+EXPECTED[0] && !copied.querySelector('[data-cx-preview]'),'clone of pending question preserves original');
  await check(el,anchor,{titleText:normal+' / '+EXPECTED,optionText:EXPECTED});
  await check(el,anchor,{titleText:normal+' / '+EXPECTED,optionText:EXPECTED,formula:true});
  assert(el.textContent===normal+' / '+EXPECTED,'ordinary + encrypted text');
  assert(unaffected.textContent===source,'unmarked text untouched');
  assert(anchor.textContent===EXPECTED && anchor.firstChild===text && opt.querySelector('a')===anchor,'nested option and text identity');
  assert(!opt.classList.contains('font-cxsecret') && !getComputedStyle(anchor).fontFamily.includes('font-cxsecret'),'clear actual class owner');
  anchor.dispatchEvent(new Event('fixture-signal'));
  assert(calls===1 && opt.querySelector('input')===box && box.checked && memo.value===source,'controls and listeners intact');
  assert(fleeting.textContent===source,'detached root ignored');
  // The actual chapter has U+2014 outside the embedded cmap. The option
  // label is a sibling of the answer, not part of the number.
  const numeric=document.createElement('li');
  numeric.className='before-after font-cxsecret';
  numeric.innerHTML='<label class="fl before"><span class="num_option">A</span></label>\n' +
    '<a class="fl after">—1</a><div class="clear"></div>';
  const number=numeric.querySelector('.after'), original=number.firstChild;
  root.append(numeric);
  const dashTitle=question('—1');
  await ready(numeric); await ready(dashTitle);
  assert(number.textContent==='-1' && number.innerText==='-1' && number.firstChild===original &&
    numeric.querySelector('.before').textContent==='A','standalone negative numeric option uses ASCII minus');
  assert(dashTitle.textContent==='—1','identical punctuation in title stays unchanged');
  await check(el,number,{titleText:normal+' / '+EXPECTED,optionText:'-1'});
  numeric.classList.add('font-cxsecret');
  await wait(20);
  assert(number.textContent==='-1','negative number survives repeated processing');
  const prefix=document.createTextNode('2');
  number.prepend(prefix);
  await wait(20);
  assert(number.textContent==='2—1','a new range prefix restores the original dash');
  prefix.remove();
  await wait(20);
  assert(number.textContent==='-1','removing the prefix restores the numeric correction');
  number.innerHTML=' <span>—</span><strong>0.25</strong> ';
  await wait(20);
  assert(number.textContent===' -0.25 ' && number.querySelector('strong').textContent==='0.25',
    'split decimal preserves formatting');
  for (const example of ['—1次','甲——乙','1—2','2024—2026','——1','一1','−1','-1','—1+2',
      '<span>2</span><span>—1</span>', '<img alt="x">—1','—1<sup>2</sup>','<span class="katex">—1</span>']) {
    number.innerHTML=example;
    const expected=number.innerHTML;
    await wait(10);
    if (number.innerHTML!==expected) throw Error('unexpected punctuation change: '+example);
  }
  assert(true,'prose, ranges, repeated dashes, images, existing signs and formulas preserved');
  number.textContent='—1';
  await wait(20);
  opt.classList.add('font-cxsecret'); await wait(30);
  assert(anchor.textContent===EXPECTED && !opt.classList.contains('font-cxsecret'),'repeated marker is idempotent');
  text.data='单选题 '+source.slice(-3);
  await wait(30);
  assert(text.data==='单选题 '+EXPECTED.slice(-3),'dynamic text update');
  const later=question(source.slice(0,4));await ready(later);
  const child=question(source.slice(5));later.append(child);
  await ready(child);
  assert(later.textContent===EXPECTED.slice(0,4)+EXPECTED.slice(5),'nested roots converted once');
  const change=question(source[0]);change.textContent=source[3];
  await ready(change);
  assert(change.textContent===EXPECTED[3],'newest text wins');
  const broken=document.createElement('style');
  broken.textContent=rule('AAAA');
  document.head.append(broken);
  const retry=question(source);
  await ready(retry,'retained');
  const preview=retry.querySelector('[data-cx-preview]');
  assert(retry.textContent===mark.repeat([...source].length) && preview?.getAttribute('data-cx-preview')===source &&
    getComputedStyle(preview,'::before').fontFamily.includes('font-cxsecret'),'bad font keeps visual original outside the text nodes');
  assert(!retry.innerText.includes(source[0]) && !retry.cloneNode(true).textContent.includes(source[0]),'no raw codes in cloned or visible text');
  await check(retry,earlyOpt,{titleText:mark.repeat([...source].length),optionText:'A '+mark});
  broken.remove();await ready(retry);
  assert(retry.textContent===EXPECTED,'font recovery');
  if (typeof UNCERTAIN_FONT==='string') {
    const mixed=question('值'+source.slice(0,3)+' + 2');
    style.textContent=rule(UNCERTAIN_FONT);
    await ready(mixed,'retained');
    await ready(single.owner,'retained');
    const uncertainLabel='【单'+mark+'题】';
    assert(single.title.textContent===single.label+'向量'+mark+single.label &&
      unknown.title.textContent===uncertainLabel+'向量'+mark+uncertainLabel,
      'a genuinely uncertain glyph in the body or label remains marked');
    const safe='值'+EXPECTED[0]+mark+EXPECTED[2]+' + 2';
    assert(mixed.textContent===safe && mixed.innerText===safe && mixed.querySelector('[data-cx-preview]'),'only blank glyph marked');
    mixed.classList.add('font-cxsecret');
    await Promise.resolve();
    assert(mixed.getAttribute('data-cx-font-fix')==='retained' && mixed.textContent===safe &&
      mixed.querySelectorAll('[data-cx-preview]').length===1 &&
      mixed.querySelector('[data-cx-preview]').getAttribute('data-cx-preview')==='值'+source.slice(0,3)+' + 2',
      'repeated marker keeps one preview and the original undecided glyph');
    const choice=question('B '+source[1]+source[2]);
    await ready(choice,'retained');
    await check(mixed,choice,{titleText:safe,optionText:'B '+mark+EXPECTED[2]});
    await check(mixed,choice,{titleText:safe,optionText:'B '+mark+EXPECTED[2],formula:true});
    choice.textContent=source[0];
    await ready(choice);
    assert(choice.textContent===EXPECTED[0] && !choice.querySelector('[data-cx-preview]'),'changing uncertain content restores normal text');
    style.textContent=rule(TEST_FONT);
    await ready(mixed);
    assert(mixed.textContent==='值'+EXPECTED.slice(0,3)+' + 2' && !mixed.querySelector('[data-cx-preview]'),'cached good font removes marker');
  }
  const replaceable=question(source);await ready(replaceable);
  if(typeof OTHER_FONT==='string'){
    style.textContent=rule(OTHER_FONT);
    for(let i=0;i<75 && replaceable.textContent!==OTHER_EXPECTED;i++)await wait(20);
    assert(replaceable.textContent===OTHER_EXPECTED,'font changed, identical codepoints remapped');
    style.textContent=rule(TEST_FONT);
    for(let i=0;i<75 && replaceable.textContent!==EXPECTED;i++)await wait(20);
    assert(replaceable.textContent===EXPECTED,'original font restored from cache');
    const late=question(source);
    await Promise.resolve();
    assert(late.getAttribute('data-cx-font-fix')==='done' && late.textContent===EXPECTED &&
      !late.querySelector('[data-cx-preview]'),'cached face resolves a new node in one observer turn');
  }
  assert(document.querySelectorAll('.font-cxsecret').length===0,'no double OCS pass');
  assert(!Array.from(document.fonts).some(f=>f.family.includes('cxLocalGlyph')),'temporary fonts released');
}

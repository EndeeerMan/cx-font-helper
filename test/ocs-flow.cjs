'use strict';

// node cx-font-helper/test/ocs-flow.cjs
// browserSource(version) returns one async function expression for a local DOM fixture.
const { execFileSync } = require('node:child_process');
const { stripTypeScriptTypes } = require('node:module');
const path = require('node:path');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const versions = ['5.7.1', '5.9.0'];
const cache = new Map();

// Two synthetic, 16x16, grayscale PNGs. No URL or image from the real page is fetched.
const samples = [
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAAAAAA6mKC9AAAADUlEQVR4nGNgGAXIAAABEAABoJMRpQAAAABJRU5ErkJggg==',
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAAAAAA6mKC9AAAAD0lEQVR4nGO4gwYYRrYAAOfc3AE0N4W6AAAAAElFTkSuQmCC'
].map(s => 'data:image/png;base64,' + s);

// These are synthetic Responses wrappers, not copies of any installed configuration.
function mockWrapper(vision) {
  function textInput(env) {
    return [{ role: 'user', content: [{ type: 'input_text', text: env.title + '\n' + env.options }] }];
  }
  function visionInput(env) {
    const text = (env.suggestion_title || env.title) + '\n' + (env.suggestion_options || env.options);
    return [{ role: 'user', content: [{ type: 'input_text', text },
      ...env.images.map(image_url => ({ type: 'input_image', image_url }))] }];
  }
  function output(res) {
    return [undefined, res.output.filter(i => i.type === 'message').flatMap(i => i.content)
      .filter(p => p.type === 'output_text').map(p => p.text).join('')];
  }
  const name = vision ? 'vision' : 'text';
  return {
    name, url: 'https://' + name + '.example.invalid/v1/responses',
    type: 'GM_xmlhttpRequest', method: 'post', responseType: 'json',
    data: {
      model: 'fixture', instructions: 'Offline test', stream: false, store: false,
      input: { handler: 'return ' + (vision ? visionInput : textInput).toString() }
    },
    handler: 'return ' + output.toString()
  };
}

function slice(source, start, end) {
  const a = source.indexOf(start);
  const b = source.indexOf(end, a + start.length);
  if (a < 0 || b < 0) throw new Error('Missing OCS source boundary: ' + start + ' / ' + end);
  return source.slice(a, b);
}

function browserSource(version) {
  if (!versions.includes(version)) throw new Error('Unsupported OCS version');
  if (cache.has(version)) return cache.get(version);
  const read = file => execFileSync('git', ['-C', path.resolve(__dirname, '../../ocsjs'), 'show',
    version + ':packages/' + file + '.ts'], { encoding: 'utf8' }).replace(/\r\n/g, '\n');
  const work = read('scripts/src/utils/work');
  const cx = read('scripts/src/projects/cx');
  const env = read('scripts/src/utils/answerer-env');
  const png = read('scripts/src/utils/png-upscaler');
  const chapter = cx.slice(cx.indexOf('const chapterTestTaskQuestionTitleTransform ='));
  const answerer = slice(chapter, 'answerer: createCommonAnswerer({', '\n\t\t\t}),').slice('answerer: '.length) + '\n})';
  const source = [
    read('core/src/core/answer-wrapper/answer.wrapper.parser'),
    read('core/src/core/utils/request'),
    read('core/src/core/answer-wrapper/answer.wrapper.handler'),
    slice(work, 'const MATH_SYMBOL_MAP:', '/**\n * 将 {@link WorkResult}'),
    slice(work, 'export function removeRedundantWords(', '\nlet answererWrapperUnsetMessage'),
    slice(work, 'export function createCommonAnswerer(', '/** 创建答题预处理信息'),
    slice(png, 'const PNG_SIG =', 'function bytesToDataUrl('),
    slice(png, 'function readUint32BE(', 'function concatUint8('),
    slice(png, 'export function getImageSize(', 'function paeth('),
    slice(env, 'function normalizeToPngDataUrl(', '/** 图片题参数占位符'),
    slice(cx, 'function getQuestionType(', '\n}') + '\n}',
    slice(chapter, 'const chapterTestTaskQuestionTitleTransform =', '/** 仅供 simplifyWorkResult'),
    'const runAnswerer = ' + answerer + ';'
  ].join('\n').replace(/^import .*$/gm, '').replace(/^export /gm, '');
  const js = stripTypeScriptTypes(source);
  const fn = `(async function runOcsFixture({titles, options = [], type = 0}) {
    const Node = globalThis.Node || {TEXT_NODE: 3, ELEMENT_NODE: 1};
    const redundanceWordsText = '', period = 0;
    const CommonProject = {scripts: {settings: {cfg: {imageOptimize: true}}}};
    const BackgroundProject = {scripts: {data: {methods: {searchAnswerInCaches: (_, next) => next()}}}};
    const $ = {isInBrowser: () => true, sleep: ms => ms ? new Promise(() => {}) : Promise.resolve()};
    const $message = {warn: () => { throw new Error('Unexpected OCS image fallback'); }};
    const fetch = () => { throw new Error('No network allowed'); };
    const bodies = {}, imageSources = [], samples = ${JSON.stringify(samples)};
    const imageToBase64 = async url => {
      imageSources.push(url);
      return samples[(imageSources.length - 1) % samples.length];
    };
    function GM_xmlhttpRequest(request) {
      const name = new URL(request.url).hostname.split('.')[0];
      if (!['text','vision'].includes(name) || bodies[name] ||
          request.method !== 'POST' || request.url !== 'https://' + name + '.example.invalid/v1/responses')
        throw new Error('Unexpected mock request');
      bodies[name] = JSON.parse(request.data);
      const output = [{type:'reasoning'}, {type:'message', content:[{type:'output_text', text:'A'}]}];
      request.onload({status:200, responseText:JSON.stringify({status:'completed',output})});
    }
    let env;
    const answererWrappers = ${JSON.stringify([mockWrapper(false), mockWrapper(true)])};
    ${js}
    AnswerWrapperParser.fromObject(answererWrappers);
    const original = buildAnswererEnv;
    buildAnswererEnv = async params => {
      const result = await original(params);
      env = result.env;
      return result;
    };
    const elements = {titles, title:titles, options, type:[{value:String(type)}]};
    const result = await runAnswerer(elements, {elements});
    if (!env || !bodies.text || !bodies.vision || result.length !== 2 ||
        !result.every(r => !r.error && r.results[0]?.answer === 'A'))
      throw new Error('OCS mock flow failed');
    return {env, text:bodies.text, vision:bodies.vision, imageSources};
  })`;
  cache.set(version, fn);
  return fn;
}

module.exports = { browserSource };

// Minimal detached DOM for the text, inline image and option branches.
function el(...children) {
  return {
    nodeType: 1, tagName: 'DIV', isConnected: false,
    childNodes: children.map(c => typeof c === 'string' ? { nodeType: 3, textContent: c } : c),
    cloneNode: () => el(...children), querySelectorAll: () => []
  };
}

async function test() {
  const formula = 'https://example.invalid/eq.png';
  const diagram = 'https://example.invalid/option.png';
  const img = src => ({ nodeType: 1, tagName: 'IMG', src });
  const marker = '〔待核字〕';
  for (const version of versions) {
    const run = vm.runInNewContext(browserSource(version), { URL, atob });
    const cases = [
      ['普通题', '求解方程', '答案甲'],
      ['题干待核', '求解方' + marker, '答案甲'],
      ['选项待核', '求解方程', '答' + marker + '甲'],
      ['公式图', '求解方程', '答案甲', true],
      ['图文混合', '求解方' + marker, '答' + marker + '甲', true]
    ];
    for (const [name, question, option, images] of cases) {
      const titles = [el('9.【多选题】', el(question), ...(images ? [img(formula)] : []))];
      const options = [el(option), el('答案乙', ...(images ? [img(diagram), img(formula)] : []))];
      const result = await run({ titles, options, type: 1 });
      const { env, text, vision, imageSources } = JSON.parse(JSON.stringify(result));
      const label = version + ' ' + name;
      assert.equal(env.type, 'multiple', label);
      // 5.9.0 inserts a semantic line break after the nested DIV; 5.7.1 did not.
      const separator = version === '5.9.0' ? '\n' : ' ';
      assert.equal(env.title, question + (images ? separator + formula : ''), label);
      assert.deepEqual(imageSources, images ? [formula, diagram] : [], label);
      assert.equal(text.input[0].content.length, 1, label);
      assert.equal(text.input[0].content[0].text, env.title + '\n' + env.options, label);
      assert.deepEqual(vision.input[0].content.slice(1), images ?
        samples.map(image_url => ({ type: 'input_image', image_url })) : [], label);
      for (const body of [text, vision]) {
        const part = body.input[0].content[0];
        assert.equal(part.type, 'input_text', label);
        assert.ok(part.text.includes(question) && part.text.includes(option) && part.text.includes('答案乙'), label);
        assert.equal(part.text.split(marker).length, (question + option).split(marker).length, label);
        assert.ok(!part.text.includes('9.【多选题】'), label);
      }
      if (images) {
        assert.match(env.options, /option\.png/, label);
        assert.ok(text.input[0].content[0].text.includes(formula), label);
        const input = vision.input[0].content[0].text;
        assert.equal(input.includes('https://'), false, label);
        assert.deepEqual(input.match(/\[图片\d+\]/g), ['[图片1]', '[图片2]', '[图片1]'], label);
      }
    }
    console.log('OCS ' + version + ' · ' + cases.length + ' 个离线场景 × 两种模拟 Responses 配置通过');
  }
}

if (require.main === module) test().catch(err => { console.error(err); process.exitCode = 1; });

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { transformWithOxc } from 'vite';
import { validateFileSignals, validateFtpSignals, validateSftpSignals, validateSqlSignals, monitoringGroups, monitoringDirections, monitoringFormats, monitoringRoles, monitoringFailures, monitoringColours, sqlAuthentications, sftpAuthentications, newFileSignal, newFtpSignal, newSftpSignal } from '../monitoring-settings.mjs';
import { defaultFlowTypeId, defaultFlowTypes } from '../flow-types.mjs';
import { sampleFlowQuery } from '../flow-sample-query.mjs';
import { describeChanges } from './admin-changes.js';

const source = (await readFile(new URL('./main.jsx', import.meta.url), 'utf8'))
  .replace(/^import .*;$/gm, '');
const { code } = await transformWithOxc(source, 'main.jsx', {
  jsx: { runtime: 'classic' }
});

function renderPage(hash, adUser='') {
  const buttons = [];
  const openedTabs = [];
  const location = { hash };
  let root;
  const context = vm.createContext({
    validateFileSignals, validateFtpSignals, validateSftpSignals, validateSqlSignals, defaultFlowTypeId, defaultFlowTypes, MonitoringSettings: () => null, AppUpdate: () => null, FileBrowser: () => null, Monitoring: () => null, describeChanges, Settings: () => null, watchTheme: () => () => {}, VersionBadge: () => null, FlowQueryRun: () => null, Monitoring: () => React.createElement('h1', null, 'Signals'),
    React: {
      ...React,
      createElement(type, props, ...children) {
        if (type === 'button') buttons.push({ props, children });
        return React.createElement(type, props, ...children);
      }
    },
    useState: React.useState,
    useRef: React.useRef,
    useEffect: React.useEffect,
    adUser,
    window: {
      location,
      open(url, target) { openedTabs.push({ url, target }); }
    },
    document: { getElementById() { return {}; } },
    createRoot() { return { render(element) { root = element; } }; }
  });
  vm.runInContext(code, context);
  root = vm.runInContext(`getRoute()==='admin'?React.createElement(Landing,{canAdmin:true,adUser,page:'admin'}):React.createElement(Landing,{canAdmin:true,adUser})`, context);
  const html = renderToStaticMarkup(root);
  return { html, buttons, openedTabs, location };
}

test('Admin opens in the same tab', () => {
  const page = renderPage('');
  const admin = page.buttons.find(button => button.props.className?.includes('admin-button'));
  assert.ok(admin, 'Admin button is present');
  admin.props.onClick();
  assert.equal(page.openedTabs.length, 0);
  assert.equal(page.location.hash, '#/admin');

  const settings = renderPage(page.location.hash).html;
  assert.match(settings, /<h1>Administration<\/h1>/);
  for (const section of ['Signals and connections', 'Flow checks', 'Network file paths', 'Who can open Admin', 'Application update', 'Files', 'Export and import']) assert.match(settings, new RegExp(`<h2>${section}</h2>`));
  assert.match(settings, /Export without passwords/);
  assert.match(settings, /Connected user/);
  assert.match(settings, /Configuration settings history/);
});

test('Existing slashless Admin links still display settings', () => {
  assert.match(renderPage('#admin').html, /<h1>Administration<\/h1>/);
});

test('Landing page identifies the authenticated user and reports when identity is unavailable', () => {
  const identified=renderPage('', 'DOMAIN\\Alice').html;
  assert.match(identified,/Connected as/);
  assert.match(identified,/DOMAIN\\Alice/);
  const unavailable=renderPage('').html;
  assert.match(unavailable,/Identity unavailable/);
});

test('Connection editors render portable credential prompts without affecting the connections list', async () => {
  const componentSource = (await readFile(new URL('./MonitoringSettings.jsx', import.meta.url), 'utf8'))
    .replace(/^import .*;$/gm, '').replace('export default function MonitoringSettings', 'function MonitoringSettings');
  const compiled = await transformWithOxc(componentSource, 'MonitoringSettings.jsx', { jsx:{ runtime:'classic' } });
  const state = [];
  let index = 0;
  let buttons = [];
  let inputs = [];
  const context = vm.createContext({
    React: {
      ...React,
      createElement(type, props, ...children) {
        if (type === 'button') buttons.push({ props, children });
        if (type === 'input') inputs.push({ props });
        return React.createElement(type, props, ...children);
      }
    },
    useState(initial) {
      const slot = index++;
      if (!(slot in state)) state[slot] = initial;
      return [state[slot], value => { state[slot] = typeof value === 'function' ? value(state[slot]) : value; }];
    },
    structuredClone, monitoringGroups, monitoringDirections, monitoringFormats, monitoringRoles, monitoringFailures, monitoringColours,
    sqlAuthentications, sftpAuthentications, newFileSignal, newFtpSignal, newSftpSignal, validateFileSignals, validateFtpSignals, validateSftpSignals,
    SqlSignalSettings: () => null,
    SearchableList: ({ items, children }) => children(items.map((item, index) => ({ item, index })))
  });
  vm.runInContext(compiled.code, context);
  const component = vm.runInContext('MonitoringSettings', context);
  const props = {
    signals:[{ ...newFileSignal(), code:'FILE', pattern:'*.json', impersonationId:'imp' }], sqlSignals:[], busy:false, onChange() {}, onSqlSignalsChange() {}, onConnectionsChange() {},
    sqlConnections:[{ id:'sql', name:'SQL', server:'server', database:'db', authentication:'SQL account', username:'user', timeout:30, hasSecret:false, requiresPassword:true }],
    sftpServers:[{ id:'sftp', name:'SFTP', host:'files', port:22, username:'user', authentication:'Password', privateKeyFile:'', hasSecret:false, requiresPassword:true }],
    fileImpersonations:[{ id:'imp', name:'Share user', username:'DOMAIN\\user', description:'Share', hasSecret:true }]
  };
  const render = () => {
    index = 0;
    buttons = [];
    inputs = [];
    return renderToStaticMarkup(React.createElement(component, props));
  };
  render();
  buttons.find(button => button.children.includes('Connections')).props.onClick();
  assert.match(render(), /File-based Impersonation/);
  buttons.find(button => button.children.includes('Edit / Test')).props.onClick();
  assert.match(render(), /Shared path to test/);
  buttons.find(button => button.children.includes('Cancel')).props.onClick();
  render();
  buttons.filter(button => button.children.includes('Edit'))[0].props.onClick();
  assert.match(render(), /Enter the password omitted from the portable export/);
  buttons.find(button => button.children.includes('Cancel')).props.onClick();
  render();
  buttons.filter(button => button.children.includes('Edit'))[1].props.onClick();
  assert.match(render(), /Enter the password or key passphrase omitted from the portable export/);
  buttons.find(button => button.children.includes('Cancel')).props.onClick();
  render();
  buttons.find(button => button.children.includes('File-based signals')).props.onClick();
  render();
  buttons.find(button => button.children.includes('Edit')).props.onClick();
  assert.match(render(), /Use file-based impersonation for all paths/);
  assert.match(render(), /Share user/);
  const toggle = () => inputs.find(input => input.props['aria-label'] === 'Use file-based impersonation for all paths');
  assert.equal(toggle().props.checked, true);
  toggle().props.onChange({ target:{ checked:false } });
  assert.doesNotMatch(render(), /<option value="imp">Share user/);
  assert.equal(toggle().props.checked, false);
  toggle().props.onChange({ target:{ checked:true } });
  assert.match(render(), /<option value="imp"/);
  buttons.find(button => button.children.includes('Cancel')).props.onClick();
  render();
  buttons.find(button => button.children.includes('SFTP signals')).props.onClick();
  assert.match(render(), /No SFTP signals configured/);
  buttons.find(button => button.children.includes('+ Add SFTP Signal')).props.onClick();
  const sftpDialog = render();
  assert.match(sftpDialog, /Add SFTP Signal/);
  assert.match(sftpDialog, /<option value="sftp" selected="">SFTP \(files\)<\/option>/);
  assert.doesNotMatch(sftpDialog, /Use file-based impersonation/);
});

function componentControls(fetch, configuration = {
  connection: { server: 'SQL-TEST', database: 'TestDB', timeout: 30 },
  paths: [{ name: 'Archive Share', value: '\\\\server\\archive' }, { name: 'FAI Output', value: '\\\\server\\output' }]
}, component = 'Admin') {
  const state = [];
  let index = 0;
  const effects = [];
  let effectIndex = 0;
  const events = new Map();
  const confirmations = [];
  let confirmResult = true;
  const context = vm.createContext({
    validateFileSignals, validateFtpSignals, validateSftpSignals, validateSqlSignals, defaultFlowTypeId, defaultFlowTypes, sampleFlowQuery, FlowQueryRun: () => null, MonitoringSettings: () => null, AppUpdate: () => null, FileBrowser: () => null, Monitoring: () => null, describeChanges, VersionBadge: () => null,
    React,
    AbortController,
    useState(initial) {
      const slot = index++;
      if (!(slot in state)) state[slot] = initial;
      return [state[slot], value => { state[slot] = typeof value === 'function' ? value(state[slot]) : value; }];
    },
    useRef(initial) {
      const slot = index++;
      return state[slot] ??= { current: initial };
    },
    useEffect(effect, dependencies) {
      const slot = effectIndex++, previous = effects[slot];
      if (!previous || dependencies.some((value, position) => value !== previous.dependencies[position])) {
        previous?.cleanup?.();
        effects[slot] = { dependencies: [...dependencies], cleanup: effect() };
      }
    },
    fetch(url, options) {
      if (url === '/api/admin/runtime-user') {
        return Promise.resolve({ ok: true, json: async () => ({ username: 'test-user' }) });
      }
      if (configuration && url === '/api/admin/configuration' && options?.method !== 'POST') {
        return Promise.resolve({ ok: true, json: async () => configuration });
      }
      return fetch(url, options);
    },
    setTimeout(callback) { callback(); },
    window: {
      location: { hash: '#/admin' },
      confirm(message) { confirmations.push(message); return confirmResult; },
      addEventListener(name, callback) { events.set(name, callback); },
      removeEventListener(name) { events.delete(name); }
    },
    document: { getElementById() { return {}; } },
    createRoot() { return { render() {} }; }
  });
  vm.runInContext(code, context);
  const render = () => {
    index = 0;
    effectIndex = 0;
    const tree = vm.runInContext(`${component}()`, context);
    const nodes = [];
    function visit(node) {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) return node.forEach(visit);
      nodes.push(node);
      visit(node.props?.children);
    }
    visit(tree);
    return {
      nodes,
      html: renderToStaticMarkup(tree),
      testButton: nodes.find(node => node.props?.className === 'test-button')
    };
  };
  render.ready = async () => {
    render();
    await new Promise(setImmediate);
  };
  render.focus = async () => {
    await events.get('focus')?.();
  };
  render.confirmations = confirmations;
  render.setConfirmResult = value => { confirmResult = value; };
  return render;
}

test('File exists checks can choose a file-based impersonation from the configured connections', async () => {
  const render = componentControls(async () => { throw new Error('No API call expected'); }, {
    connection: { timeout: 30 }, paths: [], flowTypes: defaultFlowTypes(),
    fileImpersonations: [{ id: 'imp-a', name: 'Share reader', username: 'DOMAIN\\reader', description: '', hasSecret: true }, { id: 'imp-b', name: 'Archive reader', username: 'DOMAIN\\archive', description: '', hasSecret: true }],
    flowChecks: [
      { flowTypeId: defaultFlowTypeId, name: 'Plain', connectionId: '', query: 'SELECT 1', enabled: true, checkFileExists: false, filePath: '' },
      { flowTypeId: defaultFlowTypeId, name: 'File', connectionId: '', query: 'SELECT 1', enabled: true, checkFileExists: true, filePath: '\\\\fs\\drop' }
    ]
  });
  await render.ready();
  const find = label => render().nodes.find(node => node.props?.['aria-label'] === label);
  const openCheck = position => render().nodes.filter(node => node.props?.className === 'flow-list-item')[position - 1].props.onClick();
  assert.equal(find('Use file-based impersonation 1'), undefined, 'Only shown when "check file exists in path" is enabled');
  openCheck(2);
  assert.equal(find('Use file-based impersonation 2').props.checked, false);
  assert.equal(find('File-based impersonation 2'), undefined);
  assert.match(render().html, /accessed with the API service account/);
  find('Use file-based impersonation 2').props.onChange({ target: { checked: true } });
  assert.equal(find('Use file-based impersonation 2').props.checked, true);
  assert.equal(find('File-based impersonation 2').props.value, 'imp-a');
  assert.match(render().html, /<option value="imp-a"[^>]*>Share reader<\/option><option value="imp-b"[^>]*>Archive reader<\/option>/);
  find('File-based impersonation 2').props.onChange({ target: { value: 'imp-b' } });
  assert.equal(find('File-based impersonation 2').props.value, 'imp-b');
  find('Use file-based impersonation 2').props.onChange({ target: { checked: false } });
  assert.equal(find('File-based impersonation 2'), undefined);
});

test('Generate Sample SQL Query fills each flow check and confirms before replacing a query', async () => {
  const render = componentControls(async () => { throw new Error('No API call expected'); }, {
    connection: { timeout: 30 }, paths: [], flowTypes: defaultFlowTypes(),
    flowChecks: [
      { flowTypeId: defaultFlowTypeId, name: 'Empty', connectionId: '', query: '', enabled: true, checkFileExists: false, filePath: '' },
      { flowTypeId: defaultFlowTypeId, name: 'Existing', connectionId: '', query: 'SELECT 1 AS Keep', enabled: true, checkFileExists: false, filePath: '' },
      { flowTypeId: defaultFlowTypeId, name: 'File', connectionId: '', query: '', enabled: true, checkFileExists: true, filePath: '\\\\server\\share' }
    ]
  });
  await render.ready();
  const openCheck = position => render().nodes.filter(node => node.props?.className === 'flow-list-item')[position - 1].props.onClick();
  const textarea = (nodes, number) => nodes.find(node => node.props?.['aria-label'] === `SQL Query ${number}`);
  const generate = number => { openCheck(number); return render().nodes.find(node => node.props?.['aria-label'] === `Generate Sample SQL Query for flow check ${number}`); };
  assert.ok(generate(1), 'Each flow check has a Generate Sample SQL Query button');
  assert.match(render().html, />Generate Sample SQL Query</);

  generate(1).props.onClick();
  assert.equal(render.confirmations.length, 0, 'An empty query is filled without asking');
  assert.equal(textarea(render().nodes, 1).props.value, sampleFlowQuery());

  render.setConfirmResult(false);
  generate(2).props.onClick();
  assert.equal(render.confirmations.length, 1, 'Replacing an existing query asks first');
  assert.equal(textarea(render().nodes, 2).props.value, 'SELECT 1 AS Keep');
  render.setConfirmResult(true);
  generate(2).props.onClick();
  assert.equal(textarea(render().nodes, 2).props.value, sampleFlowQuery());

  generate(3).props.onClick();
  assert.equal(textarea(render().nodes, 3).props.value, sampleFlowQuery({ checkFileExists: true }));
  assert.doesNotMatch(render().html, /Configuration saved/);
});

test('Save sends network paths to the API before reporting success', async () => {
  const requests = [];
  const render = componentControls(async (url, options) => {
    requests.push({ url, options });
    return { ok: true, json: async () => ({ success: true, portalAdmins: [] }) };
  });
  await render.ready();
  assert.equal(render().nodes.find(node => node.props?.className === 'save-button'), undefined, 'Nothing to save without a change');
  render().nodes.find(node => node.props?.['aria-label'] === 'Display name 1').props.onChange({ target: { value: 'Archive Share 2' } });
  const save = render().nodes.find(node => node.props?.className === 'save-button');
  const saving = save.props.onClick();
  assert.ok(!render().html.includes('Configuration saved'), 'Do not report success before the API responds');
  await saving;
  assert.equal(requests.length, 1, 'Save must call the API');
  assert.equal(requests[0].url, '/api/admin/configuration');
  assert.equal(requests[0].options.method, 'POST');
  const body = JSON.parse(requests[0].options.body);
  assert.equal(body.paths.length, 2);
  assert.equal(body.paths[0].name, 'Archive Share 2');
  assert.deepEqual(body.portalAdmins, []);
  assert.ok(render().html.includes('Configuration saved'));
});

test('A successful save displays a history failure warning', async () => {
  const render = componentControls(async () => ({
    ok:true, json:async () => ({ success:true, portalAdmins:[], historyWarning:'The change was saved, but configuration history could not be recorded.' })
  }));
  await render.ready();
  render().nodes.find(node => node.props?.['aria-label'] === 'Display name 1').props.onChange({ target:{value:'Changed'} });
  const result = await render().nodes.find(node => node.props?.className === 'save-button').props.onClick();
  assert.equal(result, false);
  assert.match(render().html, /configuration history could not be recorded/);
  assert.match(render().html, /Configuration saved/);
});

test('Portal Admin users are saved independently when other settings fail validation', async () => {
  const requests=[];
  const render=componentControls(async (url,options)=>{
    requests.push({url,options});
    if(url==='/api/admin/configuration')return {ok:false,json:async()=>({success:false,message:'Windows impersonation requires both a user and password.'})};
    if(url==='/api/admin/portal-admins'){
      const {portalAdmins}=JSON.parse(options.body);
      return {ok:true,json:async()=>({success:true,portalAdmins})};
    }
    throw new Error(`Unexpected request: ${url}`);
  },{connection:{server:'SQL-TEST',database:'TestDB',timeout:30},paths:[],portalAdmins:[]});
  await render.ready();
  render().nodes.find(node=>node.props?.['aria-label']==='Active Directory account').props.onChange({target:{value:'DOMAIN\\Alice'}});
  render().nodes.find(node=>node.props?.children==='+ Add user').props.onClick();
  const save=render().nodes.find(node=>node.props?.className==='save-button');
  await save.props.onClick();
  assert.deepEqual(requests.map(request=>request.url),['/api/admin/configuration','/api/admin/portal-admins']);
  assert.match(render().html,/Portal Admin users were saved/);
  assert.match(render().html,/other configuration was not saved: Windows impersonation requires both a user and password/);
});

test('Failed save shows the API error and never claims configuration was saved', async () => {
  const render = componentControls(async () => ({
    ok: false,
    json: async () => ({ success: false, message: 'Configuration file is not writable.' })
  }));
  await render.ready();
  render().nodes.find(node => node.props?.['aria-label'] === 'Display name 1').props.onChange({ target: { value: 'Archive Share 2' } });
  await render().nodes.find(node => node.props?.className === 'save-button').props.onClick();
  assert.ok(render().html.includes('Configuration file is not writable.'));
  assert.ok(!render().html.includes('Configuration saved'));
});

test('Admin reloads saved configuration and Cancel restores persisted values', async () => {
  const configuration = {
    connection: { server: 'PersistedServer', database: 'PersistedDB', timeout: 12 },
    paths: [{ name: 'Production', value: '\\\\production\\signals' }]
  };
  const render = componentControls(async () => { throw new Error('Unexpected request'); }, configuration);
  await render.ready();
  assert.ok(render().html.includes('Production'));
  render().nodes.find(node => node.props?.['aria-label'] === 'Display name 1').props.onChange({ target: { value: 'Changed' } });
  assert.match(render().html, /1 unsaved change/);
  await render().nodes.find(node => node.type === 'button' && node.props.children === 'Discard').props.onClick();
  assert.ok(render().html.includes('Production'));
});

test('Configuration load errors are visible instead of silently displaying defaults', async () => {
  const render = componentControls(async () => ({
    ok: false, json: async () => ({ message: 'Unable to load saved configuration.' })
  }), null);
  await render.ready();
  assert.ok(render().html.includes('Unable to load saved configuration.'));
  assert.ok(!render().html.includes('Configuration saved'));
});

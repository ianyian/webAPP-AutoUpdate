import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { transformWithOxc } from 'vite';
import { validateFileSignals, validateSqlSignals } from '../monitoring-settings.mjs';
import { defaultFlowTypeId, defaultFlowTypes } from '../flow-types.mjs';

const source = (await readFile(new URL('./main.jsx', import.meta.url), 'utf8'))
  .replace(/^import .*;$/gm, '');
const { code } = await transformWithOxc(source, 'main.jsx', {
  jsx: { runtime: 'classic' }
});

function renderPage(hash) {
  const buttons = [];
  const openedTabs = [];
  let root;
  const context = vm.createContext({
    validateFileSignals, validateSqlSignals, defaultFlowTypeId, defaultFlowTypes, MonitoringSettings: () => null, AppUpdate: () => null, Settings: () => null, watchTheme: () => () => {}, VersionBadge: () => null, Monitoring: () => React.createElement('h1', null, 'Signals'),
    React: {
      ...React,
      createElement(type, props, ...children) {
        if (type === 'button') buttons.push({ props, children });
        return React.createElement(type, props, ...children);
      }
    },
    useState: React.useState,
    useEffect: React.useEffect,
    window: {
      location: { hash },
      open(url, target) { openedTabs.push({ url, target }); }
    },
    document: { getElementById() { return {}; } },
    createRoot() { return { render(element) { root = element; } }; }
  });
  vm.runInContext(code, context);
  root = vm.runInContext(`getRoute()==='admin'?React.createElement(Admin,{canAdmin:true}):React.createElement(Landing,{canAdmin:true})`, context);
  const html = renderToStaticMarkup(root);
  return { html, buttons, openedTabs };
}

for (const hash of ['', '#/flow-checking']) {
  test(`Admin opens settings in a separate tab from ${hash || 'home'}`, () => {
    const page = renderPage(hash);
    const admin = page.buttons.find(button => button.props.className === 'admin-button');
    assert.ok(admin, 'Admin button is present');
    admin.props.onClick();
    assert.equal(page.openedTabs.length, 1);
    assert.equal(page.openedTabs[0].target, '_blank');

    const settings = renderPage(page.openedTabs[0].url).html;
    assert.match(settings, /<h1>Administration<\/h1>/);
    assert.match(settings, /SQL Server connection/);
    assert.match(settings, /Connection timeout/);
    assert.doesNotMatch(settings, /Server name|Database name|Current session authentication|Test connection/);
    assert.match(settings, /Network file paths/);
    assert.match(settings, /DISPLAY NAME/);
    assert.match(settings, /NETWORK PATH/);
    assert.doesNotMatch(settings, /CENTRAL COMMAND/);
  });
}

test('Existing slashless Admin links still display settings', () => {
  assert.match(renderPage('#admin').html, /<h1>Administration<\/h1>/);
});

function componentControls(fetch, configuration = {
  connection: { server: 'SQL-TEST', database: 'TestDB', timeout: 30 },
  paths: [{ name: 'Archive Share', value: '\\\\server\\archive' }, { name: 'FAI Output', value: '\\\\server\\output' }]
}, component = 'Admin') {
  const state = [];
  let index = 0;
  let effectDependencies;
  let cleanup;
  const events = new Map();
  const context = vm.createContext({
    validateFileSignals, validateSqlSignals, defaultFlowTypeId, defaultFlowTypes, MonitoringSettings: () => null, AppUpdate: () => null, VersionBadge: () => null,
    React,
    AbortController,
    useState(initial) {
      const slot = index++;
      if (!(slot in state)) state[slot] = initial;
      return [state[slot], value => { state[slot] = typeof value === 'function' ? value(state[slot]) : value; }];
    },
    useEffect(effect, dependencies) {
      if (!effectDependencies || dependencies.some((value, index) => value !== effectDependencies[index])) {
        cleanup?.();
        effectDependencies = [...dependencies];
        cleanup = effect();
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
      addEventListener(name, callback) { events.set(name, callback); },
      removeEventListener(name) { events.delete(name); }
    },
    document: { getElementById() { return {}; } },
    createRoot() { return { render() {} }; }
  });
  vm.runInContext(code, context);
  const render = () => {
    index = 0;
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
  return render;
}

test('Save sends timeout and network paths to the API before reporting success', async () => {
  const requests = [];
  const render = componentControls(async (url, options) => {
    requests.push({ url, options });
    return { ok: true, json: async () => ({ success: true }) };
  });
  await render.ready();
  render().nodes.find(node => node.type === 'input' && node.props.name === 'timeout').props.onChange({ target: { value: '15' } });
  const save = render().nodes.find(node => node.props?.className === 'save-button');
  const saving = save.props.onClick();
  assert.ok(!render().html.includes('Configuration saved'), 'Do not report success before the API responds');
  await saving;
  assert.equal(requests.length, 1, 'Save must call the API');
  assert.equal(requests[0].url, '/api/admin/configuration');
  assert.equal(requests[0].options.method, 'POST');
  const body = JSON.parse(requests[0].options.body);
  assert.deepEqual(body.connection, { timeout: 15 });
  assert.equal(body.paths.length, 2);
  assert.equal(body.paths[0].name, 'Archive Share');
  assert.ok(render().html.includes('Configuration saved'));
});

test('Failed save shows the API error and never claims configuration was saved', async () => {
  const render = componentControls(async () => ({
    ok: false,
    json: async () => ({ success: false, message: 'Configuration file is not writable.' })
  }));
  await render.ready();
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
  assert.equal(render().nodes.find(node => node.type === 'input' && node.props.name === 'timeout').props.value, '12');
  assert.ok(render().html.includes('Production'));
  render().nodes.find(node => node.type === 'input' && node.props.name === 'timeout').props.onChange({ target: { value: '50' } });
  await render().nodes.find(node => node.type === 'button' && node.props.children === 'Cancel').props.onClick();
  assert.equal(render().nodes.find(node => node.type === 'input' && node.props.name === 'timeout').props.value, '12');
});

test('Configuration load errors are visible instead of silently displaying defaults', async () => {
  const render = componentControls(async () => ({
    ok: false, json: async () => ({ message: 'Unable to load saved configuration.' })
  }), null);
  await render.ready();
  assert.ok(render().html.includes('Unable to load saved configuration.'));
  assert.ok(!render().html.includes('Configuration saved'));
});

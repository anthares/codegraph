/**
 * A made-up Ansible project, and foreign YAML to put beside it.
 *
 * Kept as text in a module, not as files on disk: a real `roles/` folder here
 * would make this repository an Ansible project to its own index. Every secret
 * is a dummy, and holds `dummy-secret` so a test can look for a leak.
 */

import * as fs from 'fs';
import * as path from 'path';

/** Project-relative path (`/`-separated) → content. */
export type ProjectFiles = Readonly<Record<string, string>>;

export const ANSIBLE_PROJECT: ProjectFiles = {
  'ansible.cfg': `[defaults]
inventory = inventory/hosts.yml
roles_path = roles
`,
  'site.yml': `---
- name: Configure web servers
  hosts: web
  become: true
  pre_tasks:
    - name: Open the firewall
      include_tasks: tasks/firewall.yml
  roles:
    - common
    - role: nginx
      tags: [web]
  tasks:
    - name: Check the service answers
      ansible.builtin.uri:
        url: http://localhost/health
`,
  'playbooks/database.yml': `---
- hosts: db
  tasks:
    - name: Install the database
      ansible.builtin.package:
        name: postgresql
        state: present
`,
  'tasks/firewall.yml': `---
- name: Allow http
  ansible.posix.firewalld:
    service: http
    state: enabled
`,
  'inventory/hosts.yml': `---
all:
  children:
    web:
      hosts:
        web1.example.com:
    db:
      hosts:
        db1.example.com:
`,
  'group_vars/all.yml': `---
app_port: 8080
app_api_token: dummy-secret-token
`,
  'group_vars/web/vault.yml': `---
tls_key_password: !vault |
  $ANSIBLE_VAULT;1.1;AES256
  00000000000000000000000000000000
`,
  'roles/common/tasks/main.yml': `---
- name: Install base packages
  ansible.builtin.package:
    name: curl
    state: present
`,
  'roles/common/handlers/main.yml': `---
- name: reload systemd
  ansible.builtin.systemd:
    daemon_reload: true
`,
  'roles/common/defaults/main.yml': `---
common_timezone: UTC
`,
  'roles/common/meta/main.yml': `---
galaxy_info:
  author: example
  description: Things every host needs
dependencies: []
`,
  'roles/nginx/tasks/main.yml': `---
- name: Install nginx package
  ansible.builtin.package:
    name: nginx
    state: present

- name: Write the site
  ansible.builtin.template:
    src: site.conf.j2
    dest: /etc/nginx/conf.d/site.conf
  notify: restart nginx

- import_tasks: tls.yml
`,
  'roles/nginx/tasks/tls.yml': `---
- name: Install the certificate
  ansible.builtin.copy:
    src: site.crt
    dest: /etc/nginx/site.crt
  notify:
    - restart nginx
`,
  'roles/nginx/handlers/main.yml': `---
- name: restart nginx
  ansible.builtin.service:
    name: nginx
    state: restarted
`,
  'roles/nginx/defaults/main.yml': `---
nginx_port: 80
nginx_admin_password: dummy-secret-password
`,
  'roles/nginx/meta/main.yml': `---
galaxy_info:
  author: example
  description: A web server
dependencies:
  - role: common
`,
};

/** YAML of other tools, with the manifests that make Drupal and Spring themselves detected. */
export const FOREIGN_PROJECT: ProjectFiles = {
  '.github/workflows/ci.yml': `name: CI
on: [push]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - name: Check out
        uses: actions/checkout@v4
      - name: Test
        run: make test
`,
  '.gitlab-ci.yml': `stages:
  - test
unit:
  stage: test
  script:
    - make test
`,
  'k8s/deployment.yaml': `apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  template:
    spec:
      containers:
      - name: web
        image: example/web:1
---
apiVersion: v1
kind: Service
metadata:
  name: web
`,
  // The list is a value of `tls`, though its dash is in the first column.
  'k8s/ingress-tls.yaml': `tls:
- hosts:
  - www.example.com
  secretName: web-tls
`,
  // A playbook held as text is not a play of this project.
  'k8s/runner-config.yaml': `apiVersion: v1
kind: ConfigMap
metadata:
  name: runner
data:
  site.yml: |
    - hosts: all
      tasks: []
`,
  'k8s/tekton/tasks/build.yaml': `apiVersion: tekton.dev/v1
kind: Task
metadata:
  name: build
spec:
  steps:
    - name: compile
      image: golang
`,
  'k8s/vars/settings.yaml': `apiVersion: v1
kind: ConfigMap
metadata:
  name: settings
data:
  level: info
`,
  'docker-compose.yml': `services:
  web:
    image: example/web:1
    environment:
      DB_PASSWORD: dummy-secret-compose
`,
  'charts/web/Chart.yaml': `apiVersion: v2
name: web
version: 0.1.0
dependencies:
  - name: redis
    version: 1.0.0
`,
  'charts/web/values.yaml': `replicaCount: 1
ingress:
  tls:
    - hosts:
        - www.example.com
`,
  'charts/web/templates/service.yaml': `{{- if .Values.service }}
apiVersion: v1
kind: Service
metadata:
  name: {{ .Release.Name }}
{{- end }}
`,
  'composer.json': `{ "require": { "drupal/core-recommended": "~10.5" } }
`,
  'web/modules/custom/shop/shop.info.yml': `name: Shop
type: module
core_version_requirement: ^10
`,
  'web/modules/custom/shop/shop.routing.yml': `shop.cart:
  path: '/cart'
  defaults:
    _controller: '\\Drupal\\shop\\Controller\\CartController::build'
  requirements:
    _permission: 'access content'
`,
  'web/modules/custom/shop/shop.services.yml': `services:
  shop.cart:
    class: Drupal\\shop\\Cart
`,
  'pom.xml': `<project><dependencies><dependency>
<groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter</artifactId>
</dependency></dependencies></project>
`,
  'src/main/resources/application.yml': `server:
  port: 8080
app:
  hosts: www.example.com
`,
};

/** The foreign project's YAML files: `[path, content]`. */
export const FOREIGN_YAML: ReadonlyArray<readonly [string, string]> = Object.entries(FOREIGN_PROJECT)
  .filter(([file]) => /\.ya?ml$/.test(file));

/** Write each file under `dir`, with its folders. */
export function writeProject(dir: string, files: ProjectFiles): void {
  for (const [file, content] of Object.entries(files)) {
    const full = path.join(dir, ...file.split('/'));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
}

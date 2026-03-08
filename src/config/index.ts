/**
 * `config` 模块统一导出入口。
 *
 * 设计意图：
 * 1. 对齐上游 Python `nanobot/config/__init__.py` 的模块导出语义。
 * 2. 给调用方提供稳定 import 路径，减少对内部文件名的耦合。
 */
export * from './schema.js';
export * from './loader.js';
export * from './paths.js';

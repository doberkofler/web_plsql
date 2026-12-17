import assert from 'node:assert';
import {describe, it, vi, expect} from 'vitest';
import {sanitizeProcName} from '../../handler/plsql/procedureSanitize.ts';
import {RequestError} from '../../handler/plsql/requestError.ts';
import {ProcedureNameCache} from './procedureNameCache.ts';
import type {Connection} from 'oracledb';
import type {configPlSqlHandlerType} from '../../types.ts';

type ValidationOrResolve = () => Promise<{outBinds: {valid: number}} | {outBinds: {resolved: string}}>;

describe('handler/plsql/procedureSanitize', () => {
	const mockExecute = vi.fn<(...args: unknown[]) => unknown>().mockResolvedValue({
		outBinds: {resolved: 'myproc'},
	});

	const mockConnection = {execute: mockExecute} as unknown as Connection;

	const defaultOptions = {
		exclusionList: [],
		requestValidationFunction: '',
	} as unknown as configPlSqlHandlerType;

	it('should return sanitized procedure name', async () => {
		const conn = mockConnection;
		const cache = new ProcedureNameCache();
		const result = await sanitizeProcName('MyProc', conn, defaultOptions, cache);
		assert.strictEqual(result, 'myproc');
	});

	it('should remove special characters', async () => {
		const conn = mockConnection;
		const cache = new ProcedureNameCache();
		const result = await sanitizeProcName('My-Proc!', conn, defaultOptions, cache);
		assert.strictEqual(result, 'myproc');
	});

	it('should throw error if procedure is in default exclusion list', async () => {
		const procName = 'sys.evil';
		const conn = mockConnection;
		const cache = new ProcedureNameCache();
		await assert.rejects(
			async () => {
				await sanitizeProcName(procName, conn, defaultOptions, cache);
			},
			(err) => {
				assert.ok(err instanceof RequestError);
				assert.ok(err.message.includes('default exclusion list'));
				return true;
			},
		);
	});

	it('should throw error if procedure is in custom exclusion list', async () => {
		const options = {...defaultOptions, exclusionList: ['custom.']};
		const procName = 'custom.evil';
		const conn = mockConnection;
		const cache = new ProcedureNameCache();
		await assert.rejects(
			async () => {
				await sanitizeProcName(procName, conn, options, cache);
			},
			(err) => {
				assert.ok(err instanceof RequestError);
				assert.ok(err.message.includes('custom exclusion list'));
				return true;
			},
		);
	});

	it('should call request validation function if provided', async () => {
		// Mock needs to handle both validation check (first call) and name resolve (second call)
		const mockExecuteSeq = vi.fn<ValidationOrResolve>();
		mockExecuteSeq.mockResolvedValueOnce({outBinds: {valid: 1}}); // requestValidationFunction
		mockExecuteSeq.mockResolvedValueOnce({outBinds: {resolved: 'myproc'}}); // resolveProcedureName

		const connection = {execute: mockExecuteSeq} as unknown as Connection;
		const options = {...defaultOptions, requestValidationFunction: 'check_valid'};
		const cache = new ProcedureNameCache();

		const result = await sanitizeProcName('myproc', connection, options, cache);
		assert.strictEqual(result, 'myproc');
		assert.strictEqual(mockExecuteSeq.mock.calls.length, 2);
	});

	it('should use cached resolution in resolveProcedureName', async () => {
		const cache = new ProcedureNameCache();
		cache.set('myproc', 'SCHEMA.MYPROC');

		const connection = {execute: vi.fn<(...args: unknown[]) => unknown>()} as unknown as Connection;

		const result = await sanitizeProcName('myproc', connection, defaultOptions, cache);
		assert.strictEqual(result, 'SCHEMA.MYPROC');

		assert.strictEqual((connection.execute as any).mock.calls.length, 0);
	});

	it('should handle resolveProcedureName failure', async () => {
		const mockExecuteFail = vi.fn<(...args: unknown[]) => unknown>().mockRejectedValue(new Error('ORA-00942'));

		const connection = {execute: mockExecuteFail} as unknown as Connection;
		const cache = new ProcedureNameCache();

		await assert.rejects(
			async () => {
				await sanitizeProcName('badproc', connection, defaultOptions, cache);
			},
			(err) => {
				assert.ok(err instanceof RequestError);
				assert.ok(err.message.includes('not found or not accessible'));
				return true;
			},
		);
	});

	it.each([true, false])('isolates validation functions and reuses case-insensitive decisions (internal first: %s)', async (internalFirst) => {
		const cache = new ProcedureNameCache();
		cache.set('report', 'SCHEMA.REPORT');
		mockExecute.mockClear();
		mockExecute.mockResolvedValueOnce({outBinds: {valid: Number(internalFirst)}}).mockResolvedValueOnce({outBinds: {valid: Number(!internalFirst)}});

		for (const internal of [internalFirst, !internalFirst]) {
			const validator = internal ? 'auth.authorize_internal' : 'auth.authorize';
			for (const name of ['report', 'REPORT']) {
				const requestValidationFunction = name === 'report' ? validator : validator.toUpperCase();
				const result = sanitizeProcName(name, mockConnection, {...defaultOptions, requestValidationFunction}, cache);
				if (internal) {
					await expect(result).resolves.toBe('SCHEMA.REPORT');
				} else {
					await expect(result).rejects.toThrow('not valid according to the request validation function');
				}
			}
		}
		expect(mockExecute).toHaveBeenCalledTimes(2);
	});

	it('isolates identical validator and procedure names across handlers and honors cache resets', async () => {
		const first = new ProcedureNameCache();
		const second = new ProcedureNameCache();
		first.set('report', 'SCHEMA.REPORT');
		const options = {...defaultOptions, requestValidationFunction: 'auth.authorize'};
		mockExecute.mockClear();
		mockExecute
			.mockResolvedValueOnce({outBinds: {valid: 1}})
			.mockResolvedValueOnce({outBinds: {valid: 0}})
			.mockResolvedValueOnce({outBinds: {valid: 0}});

		await expect(sanitizeProcName('report', mockConnection, options, first)).resolves.toBe('SCHEMA.REPORT');
		await expect(sanitizeProcName('report', mockConnection, options, second)).rejects.toThrow('not valid according to the request validation function');
		await expect(sanitizeProcName('report', mockConnection, options, first)).resolves.toBe('SCHEMA.REPORT');
		first.clear();
		await expect(sanitizeProcName('report', mockConnection, options, first)).rejects.toThrow('not valid according to the request validation function');
		expect(mockExecute).toHaveBeenCalledTimes(3);
	});

	it('should handle requestValidationFunction caching', async () => {
		const mockExecuteSeq = vi
			.fn<(sql: string) => Promise<{outBinds: {valid: number}}> | Promise<{outBinds: {resolved: string}}>>()
			.mockImplementation((sql: string) => {
				if (sql.includes('check_valid')) {
					return Promise.resolve({outBinds: {valid: 1}});
				}
				return Promise.resolve({outBinds: {resolved: 'myproc'}});
			});

		const connection = {execute: mockExecuteSeq} as unknown as Connection;
		const options = {...defaultOptions, requestValidationFunction: 'check_valid'};
		const cache = new ProcedureNameCache();

		// First call: validation hit DB, resolution hit DB
		await sanitizeProcName('myproc_unique_1', connection, options, cache);
		// Second call: validation hit DB (different name), resolution hit DB
		await sanitizeProcName('myproc_unique_2', connection, options, cache);

		// 2 validation calls + 2 resolution calls = 4 calls total
		assert.strictEqual(mockExecuteSeq.mock.calls.length, 4);
	});

	it('should handle zod parsing failure in loadRequestValid', async () => {
		const mockExecuteFail = vi
			.fn<(sql: string) => Promise<{outBinds: {valid: string}}> | Promise<{outBinds: {resolved: string}}>>()
			.mockImplementation((sql: string) => {
				if (sql.includes('check_valid')) {
					return Promise.resolve({outBinds: {valid: 'not-a-number'}});
				}
				return Promise.resolve({outBinds: {resolved: 'myproc'}});
			});

		const connection = {execute: mockExecuteFail} as unknown as Connection;
		const options = {...defaultOptions, requestValidationFunction: 'check_valid'};
		const cache = new ProcedureNameCache();

		try {
			await sanitizeProcName('myproc_fresh_zod', connection, options, cache);
			assert.fail('Should have thrown');
		} catch (err) {
			const error = err as Error;
			assert.ok(error.message.includes('Internal error when parsing'), `Actual message: ${error.message}`);
		}
	});

	it('should throw error if request validation function returns invalid', async () => {
		const mockExecuteSeq = vi.fn<(...args: unknown[]) => unknown>().mockResolvedValueOnce({
			outBinds: {valid: 0},
		});

		const connection = {execute: mockExecuteSeq} as unknown as Connection;
		const options = {...defaultOptions, requestValidationFunction: 'check_valid'};
		const cache = new ProcedureNameCache();

		await assert.rejects(
			async () => {
				await sanitizeProcName('myproc_invalid', connection, options, cache);
			},
			(err) => {
				assert.ok(err instanceof RequestError);
				assert.ok(err.message.includes('not valid according to the request validation function'));
				return true;
			},
		);
	});

	it('should handle resolveProcedureName returning null/empty', async () => {
		const mockExecuteNull = vi.fn<(...args: unknown[]) => unknown>().mockResolvedValue({
			outBinds: {resolved: null},
		});

		const connection = {execute: mockExecuteNull} as unknown as Connection;
		const cache = new ProcedureNameCache();

		await assert.rejects(
			async () => {
				await sanitizeProcName('nullproc', connection, defaultOptions, cache);
			},
			(err) => {
				assert.ok((err as Error).message.includes('not found or not accessible'));
				return true;
			},
		);
	});

	it('should handle special characters in removeSpecialCharacters', async () => {
		// Test various characters including those allowed: . _ # $
		const input = 'abc!@%^&*()_+={}|[]\\:";\'<>?,./~`123_#$.';
		const mockExecute = vi.fn<(...args: unknown[]) => unknown>().mockResolvedValue({outBinds: {resolved: 'CLEANED'}});

		const connection = {execute: mockExecute} as unknown as Connection;
		const cache = new ProcedureNameCache();

		await sanitizeProcName(input, connection, defaultOptions, cache);
		expect(mockExecute).toHaveBeenCalledWith(
			expect.any(String),
			expect.objectContaining({
				name: expect.objectContaining({val: 'abc_.123_#$.'}),
			}),
		);
	});

	it('should handle null/undefined procedure name', async () => {
		const mockExecute = vi.fn<(...args: unknown[]) => unknown>().mockResolvedValue({outBinds: {resolved: 'DEFAULT'}});

		const connection = {execute: mockExecute} as unknown as Connection;
		const cache = new ProcedureNameCache();

		// @ts-expect-error - testing null input
		await expect(sanitizeProcName(null, connection, defaultOptions, cache)).rejects.toThrow(/.*/u);
		// @ts-expect-error - testing undefined input
		await expect(sanitizeProcName(undefined, connection, defaultOptions, cache)).rejects.toThrow(/.*/u);
	});

	it('should handle resolveProcedureName returning NULL in outBinds', async () => {
		const mockExecuteNull = vi.fn<(...args: unknown[]) => unknown>().mockResolvedValue({
			outBinds: {resolved: undefined},
		});

		const connection = {execute: mockExecuteNull} as unknown as Connection;
		const cache = new ProcedureNameCache();

		await expect(sanitizeProcName('nullproc', connection, defaultOptions, cache)).rejects.toThrow('not found or not accessible');
	});
});
/*
 *	Express middleware for Oracle PL/SQL
 */

import debugModule from 'debug';
const debug = debugModule('webplsql:handlerPlSql');

import {processRequest} from './request.ts';
import {ProcedureNameCache} from './procedureNameCache.ts';
import {RequestError} from './requestError.ts';
import {errorPage} from './errorPage.ts';
import {Cache} from '../../util/cache.ts';
import type {RequestHandler, Request, Response, NextFunction} from 'express';
import type {Pool} from 'oracledb';
import type {configPlSqlType, argsType} from '../../types.ts';
import type {AdminContext} from '../../server/adminContext.ts';

type WebPlSqlRequestHandler = RequestHandler & {
	procedureNameCache: Cache<string>;
	argumentCache: Cache<argsType>;
};

/**
 * express.Request handler
 * @param req - The req object represents the HTTP request.
 * @param res - The res object represents the HTTP response that an Express app sends when it gets an HTTP request.
 * @param _next - The next function.
 * @param connectionPool - The connection pool.
 * @param options - the options for the middleware.
 * @param procedureNameCache - The procedure name cache.
 * @param argumentCache - The argument cache.
 */
const requestHandler = async (
	req: Request,
	res: Response,
	_next: NextFunction,
	connectionPool: Pool,
	options: configPlSqlType,
	procedureNameCache: ProcedureNameCache,
	argumentCache: Cache<argsType>,
): Promise<void> => {
	try {
		let authenticatedUser: string | null = null;

		// authentication logic
		if (options.auth?.type === 'basic') {
			const b64auth = (req.headers.authorization ?? '').split(' ')[1] ?? '';
			const [login, password] = Buffer.from(b64auth, 'base64').toString().split(':');

			if (login) {
				authenticatedUser = await options.auth.callback({username: login, password}, connectionPool);
			}

			if (authenticatedUser === null) {
				const realm = options.auth.realm ?? 'PL/SQL Gateway';
				res.set('WWW-Authenticate', `Basic realm="${realm}"`);
				res.status(401).send('Authentication required.');
				return;
			}
		} else if (options.auth?.type === 'custom') {
			authenticatedUser = await options.auth.callback(req, connectionPool);

			if (authenticatedUser === null) {
				res.status(401).send('Authentication required.');
				return;
			}
		}

		// should we switch to the default page if there is one defined
		if (typeof req.params.name !== 'string' || req.params.name.length === 0) {
			if (typeof options.defaultPage === 'string' && options.defaultPage.length > 0) {
				const currentUrl = new URL(req.originalUrl, 'http://localhost');
				const basePath = currentUrl.pathname.endsWith('/') ? currentUrl.pathname : `${currentUrl.pathname}/`;
				const defaultPage = options.defaultPage.replace(/^\/+/u, '');
				const newUrl = `${basePath}${defaultPage}${currentUrl.search}`;
				debug(`Redirect to the url "${newUrl}"`);
				res.redirect(newUrl);
			} else {
				errorPage(req, res, options, new RequestError('No procedure name given and no default page has been specified'));
			}
		} else {
			// request handler
			await processRequest(req, res, options, connectionPool, procedureNameCache, argumentCache, authenticatedUser);
		}
	} catch (err) {
		errorPage(req, res, options, err);
	}
};

/**
 * Express middleware.
 *
 * @param connectionPool - The connection pool.
 * @param config - The configuration options.
 * @param adminContext - Optional admin context for self-registration and stats tracking.
 * @returns The handler.
 */
export const handlerWebPlSql = (
	connectionPool: Pool,
	config: configPlSqlType,
	adminContext?: AdminContext,
): WebPlSqlRequestHandler & {procedureNameCache: Cache<string>; argumentCache: Cache<argsType>} => {
	debug('options', config);

	const procedureNameCache = new ProcedureNameCache();
	const argumentCache = new Cache<argsType>();

	// Self-register with AdminContext
	if (adminContext) {
		adminContext.registerHandler(config.route, connectionPool, procedureNameCache, argumentCache);
	}

	/**
	 * @param req - The request.
	 * @param res - The response.
	 * @param next - The next function.
	 */
	const handler = ((req: Request, res: Response, next: NextFunction) => {
		void requestHandler(req, res, next, connectionPool, config, procedureNameCache, argumentCache);
	}) as WebPlSqlRequestHandler;

	handler.procedureNameCache = procedureNameCache;
	handler.argumentCache = argumentCache;

	return handler;
};
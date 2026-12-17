import {Cache} from '../../util/cache.ts';

/** One handler owns both name resolution and authorization for its database. */
export class ProcedureNameCache extends Cache<string> {
	public readonly validation = new Cache<boolean>();

	/** Administrative cache resets must also discard cached grants and denials. */
	public override clear(): void {
		super.clear();
		this.validation.clear();
	}
}
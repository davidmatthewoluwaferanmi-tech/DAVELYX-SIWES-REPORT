// Document renderers are added in Checkpoint E. Until then a job that reaches the render stage
// fails cleanly and its reserved credit is released.
import { AppError } from '../errors.js';

export async function renderOutputs() {
  throw new AppError(503, 'RENDER_UNAVAILABLE', 'Document formatting is not available yet.');
}

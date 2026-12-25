// The renderers over the committed templates. The generator imports the renderers without them, so it can run while the
// generated file is missing or broken.
import { CLI_NAME } from '../product.ts';
import { RUNTIME_VERSION } from '../version.ts';
import { renderGuideFrom, type GuideContext, type GuideSection } from './guide.ts';
import { HOME_CLAUDE_STRATEGY, homeDocsFrom, type HomeClaudeStrategy, type HomeDocs } from './home-docs.ts';
import { GUIDE_TEMPLATE, HOME_AGENTS_TEMPLATE } from './templates.generated.ts';

export const CURRENT_GUIDE_CONTEXT: GuideContext = { cli: CLI_NAME, runtime: RUNTIME_VERSION };

export function renderGuide(context: GuideContext = CURRENT_GUIDE_CONTEXT, section: GuideSection = 'core'): string {
  return renderGuideFrom(GUIDE_TEMPLATE, context, section);
}

export function homeDocsOf(
  context: GuideContext = CURRENT_GUIDE_CONTEXT,
  strategy: HomeClaudeStrategy = HOME_CLAUDE_STRATEGY,
): HomeDocs {
  return homeDocsFrom(HOME_AGENTS_TEMPLATE, context, strategy);
}

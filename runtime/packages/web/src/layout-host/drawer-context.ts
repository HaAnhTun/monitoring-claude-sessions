// Whether the project list of the layout is the drawer of the Workspace: below 1024 px, beside a terminal whose header opens
// it (ADR 0126). Without a host the list is a column, as a panel of its own.
import { createContext } from 'react';

export const ListDrawerContext = createContext(false);

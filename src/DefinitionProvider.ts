import * as vscode from 'vscode';
import {Config} from './config';
import {ProjectManager} from './projectmanager';
import {guessDefinitions, symbolKeys, toLocation} from './symbols';



/**
 * DefinitionProvider for assembly language.
 * Called from vscode e.g. for "Goto definition".
 */
export class DefinitionProvider implements vscode.DefinitionProvider {
    constructor(protected projects: ProjectManager) {
    }


    /**
     * Called from vscode if the user selects "Goto definition".
     * @param document The current document.
     * @param position The position of the word for which the definition should be found.
     * @param token
     */
    public async provideDefinition(document: vscode.TextDocument, position: vscode.Position, _token: vscode.CancellationToken): Promise<vscode.Location[] | undefined> {
        const config = Config.getConfigForDoc(document);
        if (!config.enableGotoDefinition)
            return undefined;
        const project = await this.projects.getProject(document);
        if (!project)
            return undefined;

        // INCLUDE "file": go to the file
        const include = project.includeAt(document.fileName, position.line, position.character);
        if (include) {
            if (!include.target)
                return undefined;
            return [new vscode.Location(vscode.Uri.file(include.target), new vscode.Position(0, 0))];
        }

        const locations: vscode.Location[] = [];
        for (const occurrence of project.occurrencesAt(document.fileName, position.line, position.character)) {
            if (!occurrence.key) {
                locations.push(...guessDefinitions(project, occurrence.written, occurrence.roots).map(toLocation));
                continue;
            }
            // A shared INCLUDE may resolve this token differently in each assembly.
            for (const root of occurrence.roots) {
                const roots = [root];
                for (const key of symbolKeys(project, occurrence, position.character, roots)) {
                    for (const def of project.getDefinitionsOrOthers(key, roots)) {
                        locations.push(toLocation(def));
                        if (def.derivedFrom)
                            locations.push(...project.getDefinitionsOrOthers(def.derivedFrom, roots).map(toLocation));
                    }
                }
            }
        }
        // A name made by a macro expansion is defined at the same place as the label in the macro
        const seen = new Set<string>();
        return locations.filter(l => {
            const id = `${l.uri.toString()}|${l.range.start.line}|${l.range.start.character}`;
            if (seen.has(id))
                return false;
            seen.add(id);
            return true;
        });
    }
}

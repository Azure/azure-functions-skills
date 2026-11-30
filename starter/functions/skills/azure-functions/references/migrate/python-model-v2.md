# Python programming model v2

Use this reference to change from configuration-based functions to decorator-based functions.

- Start with the [Python v2 programming model reference](https://learn.microsoft.com/en-us/azure/azure-functions/functions-reference-python?pivots=python-mode-decorators#programming-model). Select the v1 model on the same page only if you need to compare the source model.
- For a binding used by the app, select its Python example from [supported bindings](https://learn.microsoft.com/en-us/azure/azure-functions/functions-triggers-bindings#supported-bindings).

These sources describe the models. They are not a dedicated migration guide. Preserve function names, routes, authorization, and binding settings when moving the definitions into code.

## Migration steps

1. Run `check project --dir <folder>` and use `lifecycle --lang python` to check the
   effective versions. Migrate every function in the app in the same stage. The
   [official v2 samples guide](https://github.com/Azure-Samples/functions-docs-python-v2/blob/main/getting_started.md)
   states that mixing v1 and v2 functions in the same app is not supported. If the
   user wants a partial migration, split the app only with separate approval.
2. Create `function_app.py` at the project root with `app = func.FunctionApp()`.
   This is the default and recommended name. For an existing project, check
   `PYTHON_SCRIPT_FILE_NAME` for an override. For a large app, put related functions in
   `func.Blueprint()` files and register each with `app.register_functions(bp)`.
   If the app has Durable orchestrator, activity, entity, or client functions, use
   `app = df.DFApp()` from `azure.durable_functions` instead. Only `DFApp` and
   Durable SDK blueprints expose the Durable decorators. The
   [Durable bindings reference](https://learn.microsoft.com/azure/durable-task/durable-functions/durable-functions-bindings?pivots=programming-language-python)
   requires `azure-functions-durable` 1.2.2 or later. Replace the v1
   `main = df.Orchestrator.create(...)` and `df.Entity.create(...)` wrappers with
   decorated functions. Keep orchestrators non-`async`. This is a model change,
   not a Durable extension migration.
3. For each `function.json`, find the actual handler from `scriptFile` and
   `entryPoint` (defaults: `__init__.py` and `main`). Keep the v1 folder name as the
   function name with `@app.function_name(name="<folder>")`. The Python method
   name can differ.
4. Convert each binding to its decorator. Preserve direction, the binding `name`
   as `arg_name`, paths, queue or container names, `connection` setting names,
   `dataType` as `data_type`, and `cardinality`. A `$return` output becomes the
   return value. Preserve each function's HTTP `authLevel`, `methods`, and `route`
   instead of relying on a different app-level `http_auth_level` default.
5. Replace entry-point relative imports such as `from .helper import x` and
   `from ..shared_code import y` with imports that resolve from the project root.
   Keep shared helper modules and their behavior.
6. Preserve the disabled state. Move `"disabled": true` in `function.json` to
   `AzureWebJobs.<FunctionName>.Disabled` for the same name. Update local settings
   as needed. Use the configure playbook for separately approved Azure settings.
7. Keep `host.json`, existing `local.settings.json` values, and `requirements.txt`
   entries unless this migration requires a change. On Python 3.13 and later,
   replace any `azure-functions-runtime-v1` reference, pinned or not, with
   `azure-functions-runtime`.
8. Once every function has a decorator-based registration, exclude the old
   `function.json` files from the candidate before verifying it. Run the existing
   tests, `local verify --dir <folder>`, and `check project --dir <folder>`.
   Confirm every expected function registers. Keep the v1 baseline restorable.
   Remove empty legacy function folders from the candidate after registration passes.
9. Keep the Python version. For a requested or required language update, use
   `docs get migrate/python-language` as a separate stage.

## Definition of done

For each app and phase, record `pass`, `fail`, `blocked`, or `not-applicable` for
each stable ID with the artifact, evidence, and applicability reason. A missing
tool or permission is a blocker, not a reason to mark a check not applicable.

| ID | Required condition | Evidence and applicability |
| --- | --- | --- |
| PM-01 | Supported Python version and Functions v4 runtime; the language version is unchanged in this stage | Effective project and app settings before and after |
| PM-02 | Each v1 function has one decorator-based function with the same name, trigger, route, methods, and authorization level | Function inventory before and after, and the diff |
| PM-03 | Each binding keeps its direction, argument name, path or queue, and connection setting name | `function.json` values compared with the decorators |
| PM-04 | No `function.json` file stays for a migrated function, no v1 function remains in the app, and blueprints are registered on the app | File list and `register_functions` calls |
| PM-05 | Existing unit and local tests succeed | Actual commands and results; N/A only if inventory proves that no tests exist |
| PM-06 | The local host starts and lists every expected function with no indexing errors | Expected versus actual function list and redacted host logs |
| PM-07 | Shared helper imports resolve, the disabled state of each function stays, every worker runtime package reference matches model v2, and Durable functions use `DFApp` | Import check or host start, settings diff, and `requirements.txt` diff; runtime package part N/A when no worker runtime package is referenced; Durable part N/A when there are no Durable functions |

When a Python language stage is requested or required, also apply `PY-POST-01` to
`PY-POST-03` from `docs get migrate/python-language`.

import { makeSecretProviderDefinitionRegistry } from "@treyam/secret-provider-core/shared/definition";
import * as OnePassword from "@treyam/secret-provider-onepassword/shared/definition";

export const builtInSecretProviderDefinitions = makeSecretProviderDefinitionRegistry([
  OnePassword.definition,
]);

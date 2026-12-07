module.exports = function (api) {
  const production = api.env('production');
  return {
    presets: ['babel-preset-expo'],
    plugins: production ? [function removeConsole({ types }) {
      return {
        visitor: {
          CallExpression(path, state) {
            if (!state.filename?.includes('/apps/android/src/')) return;
            const callee = path.node.callee;
            if (types.isMemberExpression(callee) && types.isIdentifier(callee.object, { name: 'console' })
              && !path.scope.hasBinding('console')) {
              path.replaceWith(types.unaryExpression('void', types.numericLiteral(0)));
            }
          },
        },
      };
    }] : [],
  };
};

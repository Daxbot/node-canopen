const js = require('@eslint/js');
const globals = require('globals');
const mocha = require('eslint-plugin-mocha').default;
const jsdoc = require('eslint-plugin-jsdoc');

module.exports = [
    js.configs.recommended,
    mocha.configs.recommended,
    jsdoc.configs['flat/recommended'],
    {
        languageOptions: {
            ecmaVersion: 2021,
            sourceType: 'commonjs',
            globals: {
                ...globals.node,
            },
        },
        rules: {
            'indent': [
                'error',
                4,
                {
                    'SwitchCase': 1,
                    'MemberExpression': 'off'
                }
            ],
            'brace-style': [
                'error',
                'stroustrup'
            ],
            'curly': [
                'error',
                'multi-or-nest',
                'consistent'
            ],
            'max-len': [
                'warn',
                {
                    'code': 80,
                    'tabWidth': 4,
                    'comments': 120,
                    'ignoreUrls': true,
                    'ignoreStrings': true,
                    'ignoreRegExpLiterals': true
                }
            ],
            'quotes': [
                'warn',
                'single',
                {
                    'avoidEscape': true,
                    'allowTemplateLiterals': true
                }
            ],
            'jsdoc/no-undefined-types': [
                'warn',
                {
                    'definedTypes': ['DataObject', 'Iterable', 'IterableIterator']
                }
            ],
            // Added to the recommended sets after eslint 8 and
            // eslint-plugin-jsdoc 38. Off to keep the old results.
            'no-useless-assignment': 'off',
            'jsdoc/tag-lines': 'off',
            'jsdoc/reject-any-type': 'off',
            'jsdoc/reject-function-type': 'off',
            'no-trailing-spaces': 'error',
            'no-control-regex': 'off',
            'no-unused-vars': ['error', { 'caughtErrors': 'none' }],
            'no-console': 'error',
            'camelcase': 'error',
            'semi': 'error',
            'eqeqeq': ['error', 'always', { 'null': 'ignore' }],
            'prefer-const': ['error', { 'destructuring': 'all' }],
            'consistent-return': 'error',
            'no-promise-executor-return': 'error',
            'no-shadow': 'error',
            'no-use-before-define': [
                'error',
                {
                    'functions': false,
                    'classes': false
                }
            ],
            'no-var': 'error',
            'no-throw-literal': 'error',
            'prefer-promise-reject-errors': 'error',
            'array-callback-return': 'error',
            'no-self-compare': 'error',
            'no-unmodified-loop-condition': 'error',
            'no-template-curly-in-string': 'error',
            'no-constructor-return': 'error'
        },
    },
];

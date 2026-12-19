/*
 * appGrafo1.cpp
 * Act 4.1 - Grafo: sus representaciones y sus recorridos
 * TC1031 Programación de estructuras de datos y algoritmos fundamentales
 *
 * Nombre: Sebastián Noriega Olavarrieta
 *
 * Descripción:
 *   Lee un grafo NO dirigido (n vértices y m arcos), lo guarda en una Matriz de
 *   Adyacencia y en una Lista de Adyacencia, e imprime ambas. Después imprime el
 *   recorrido BFS (con la lista) y el recorrido DFS (con la matriz) a partir de cada
 *   uno de los vértices.
 *
 * Compilación: g++ -std=c++17 -o appGrafo1 appGrafo1.cpp
 * Uso:         ./appGrafo1 < in1.txt        (la entrada es: n m y luego m líneas "a b")
 *
 * En la documentación: n es el número de vértices y m el número de arcos.
 */
#include <iostream>
#include <queue>
#include <vector>
using namespace std;

/*
 * loadGraph
 * Descripción: Lee los m arcos de un grafo no dirigido y los guarda en una matriz de
 *              adyacencia y en una lista de adyacencia. Como el grafo no es dirigido,
 *              cada arco "a b" se registra en los dos sentidos (a->b y b->a).
 * Entrada: n (cantidad de vértices) y m (cantidad de arcos), enteros positivos; la
 *          matriz y la lista, que se llenan por referencia.
 * Salida: Nada (la matriz y la lista quedan cargadas).
 * Precondición: n y m son enteros positivos y los arcos tienen vértices entre 0 y n-1.
 * Postcondición: matriz[a][b] = matriz[b][a] = true por cada arco, y b está en lista[a]
 *                y a está en lista[b], en el orden en que se leyeron los arcos.
 * Complejidad: O(n^2 + m): inicializar la matriz cuesta O(n^2) y cada arco se guarda en O(1).
 */
void loadGraph(int n, int m, vector<vector<bool>> &matriz, vector<vector<int>> &lista) {
    matriz.assign(n, vector<bool>(n, false));
    lista.assign(n, vector<int>());
    for (int i = 0; i < m; i++) {
        int a, b;
        cin >> a >> b;
        matriz[a][b] = true;
        matriz[b][a] = true;
        lista[a].push_back(b);
        lista[b].push_back(a);
    }
}

/*
 * dfsVisita (auxiliar de DFS)
 * Descripción: Visita un vértice, lo imprime y se llama recursivamente con cada vecino
 *              no visitado, revisando los vecinos en orden ascendente (de la matriz).
 * Entrada: La matriz de adyacencia, el vértice a visitar y el arreglo de visitados.
 * Salida: Nada (imprime el vértice).
 * Precondición: El vértice existe y todavía no está visitado.
 * Postcondición: Quedan visitados todos los vértices alcanzables desde ese vértice.
 * Complejidad: O(n^2) en total para un recorrido completo: cada vértice se visita una vez y
 *              por cada uno se revisa su renglón completo de la matriz (n celdas).
 */
void dfsVisita(const vector<vector<bool>> &matriz, int v, vector<bool> &visitado) {
    visitado[v] = true;
    cout << " " << v;
    for (int u = 0; u < (int)matriz.size(); u++) {
        if (matriz[v][u] && !visitado[u]) {
            dfsVisita(matriz, u, visitado);
        }
    }
}

/*
 * DFS
 * Descripción: Imprime el recorrido en profundidad (Depth First Search) del grafo a partir
 *              de un vértice inicial, usando la matriz de adyacencia.
 * Entrada: La matriz de adyacencia y el vértice inicial.
 * Salida: Nada (imprime "DFS:" seguido de los vértices en el orden en que se visitan).
 * Precondición: El vértice inicial existe y el grafo está cargado en la matriz.
 * Postcondición: Nada (el grafo no cambia).
 * Complejidad: O(n^2), se revisa el renglón de la matriz de cada vértice visitado.
 */
void DFS(const vector<vector<bool>> &matriz, int inicio) {
    vector<bool> visitado(matriz.size(), false);
    cout << "DFS:";
    dfsVisita(matriz, inicio, visitado);
    cout << endl;
}

/*
 * BFS
 * Descripción: Imprime el recorrido en anchura (Breadth First Search) del grafo a partir de
 *              un vértice inicial, usando la lista de adyacencia y una fila (queue). Se
 *              visita primero el vértice inicial, luego todos sus vecinos, luego los vecinos
 *              de esos, y así sucesivamente.
 * Entrada: La lista de adyacencia y el vértice inicial.
 * Salida: Nada (imprime "BFS:" seguido de los vértices en el orden en que se visitan).
 * Precondición: El vértice inicial existe y el grafo está cargado en la lista.
 * Postcondición: Nada (el grafo no cambia).
 * Complejidad: O(n + m), cada vértice entra una vez a la fila y cada lista se recorre una vez.
 */
void BFS(const vector<vector<int>> &lista, int inicio) {
    vector<bool> visitado(lista.size(), false);
    queue<int> fila;
    visitado[inicio] = true;
    fila.push(inicio);
    cout << "BFS:";
    while (!fila.empty()) {
        int v = fila.front();
        fila.pop();
        cout << " " << v;
        for (int u : lista[v]) {
            if (!visitado[u]) {
                visitado[u] = true;
                fila.push(u);
            }
        }
    }
    cout << endl;
}

/*
 * main
 * Descripción: Lee n y m, carga el grafo, imprime la matriz y la lista de adyacencia, y
 *              luego el BFS y el DFS a partir de cada vértice (del 0 al n-1).
 * Complejidad: O(n^3 + n*m): cargar el grafo es O(n^2 + m); imprimir la matriz y la lista es
 *              O(n^2 + m); los n BFS cuestan O(n(n + m)) y los n DFS cuestan O(n * n^2) = O(n^3).
 *              Domina O(n^3) por los n recorridos DFS con matriz.
 */
int main() {
    int n, m;
    cin >> n >> m;
    vector<vector<bool>> matriz;
    vector<vector<int>> lista;
    loadGraph(n, m, matriz, lista);

    cout << "Matriz de adyacencias" << endl;
    for (int i = 0; i < n; i++) {
        cout << i << ":";
        for (int j = 0; j < n; j++) {
            cout << " " << (matriz[i][j] ? "T" : "F");
        }
        cout << endl;
    }

    cout << endl << "Lista de adyacencias" << endl;
    for (int i = 0; i < n; i++) {
        cout << i;
        for (int u : lista[i]) {
            cout << " -> " << u;
        }
        cout << endl;
    }

    cout << endl;
    for (int i = 0; i < n; i++) {
        BFS(lista, i);
    }
    cout << endl;
    for (int i = 0; i < n; i++) {
        DFS(matriz, i);
    }
    return 0;
}

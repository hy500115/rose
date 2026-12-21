
#include <fstream>
#include <algorithm>
#include <stdlib.h>
#include <cstdlib>
#include <string>
#include <math.h>
#include <NTL/GF2X.h>
#include <NTL/GF2.h>
#include <NTL/GF2XFactoring.h>
#include <NTL/vector.h>
#include <NTL/BasicThreadPool.h>
#include <omp.h>
#include<thread>
#include<vector>
#include<ctime>
#include<cmath>
#include <sstream>
#include <bitset>
#include <time.h>
#ifdef _WIN32
#include <chrono>
#endif
using namespace std;
using namespace NTL;

string GF2X_to_String(GF2X x) {
	vector<char> arr;
	for (int i = 0; i < deg(x) + 1; i++)
	{
		if (x[i] == GF2(0))
		{
			arr.push_back('0');
		}
		else
		{
			arr.push_back('1');
		}
	}
	string ret;
	for (int i = 0; i < arr.size(); i++)
	{
		ret += arr[i];
	}

	return ret;
}

unsigned long GF2X_to_Decimal(GF2X x, int m) {
	vector<char> arr;
	for (int i = 0; i < deg(x) + 1; i++)
	{
		if (x[i] == GF2(0))
		{
			arr.push_back('0');
		}
		else
		{
			arr.push_back('1');
		}
	}
	string ret;
	for (int i = 0; i < arr.size(); i++)
	{
		ret += arr[i];
	}
	for (int i = 0; i < m - deg(x) - 1; i++)
	{
		ret += '0';
	}

	bitset<64> t(ret);

	return t.to_ulong();
}

vector<string> generateSequence(const int n) {

	vector<string> vec_Sequence;
	const int count = 1 << n;
	vec_Sequence.reserve(count);
	for (int i = 0; i < count; i++)
	{
		string s(n, '0');
		for (int bit = 0; bit < n; bit++)
			s[n - 1 - bit] = ((i >> bit) & 1) ? '1' : '0';
		vec_Sequence.push_back(s);
	}
	return vec_Sequence;
}

//vector<string> generateSequence(int n) {
//
//	vector<string> vec_Sequence;
//	char* arr = new char[n];
//	//char* arr = (char*)malloc(sizeof(char) * n);
//	//string arr;
//	for (int i = 0; i < n; i++)
//	{
//		arr[i] = '0';
//	}
//	for (int i = 0; i < pow(2, n); i++)
//	{
//		//cout << arr << endl;
//		//string sq = (string)arr;
//
//		string sq = ((string)arr).substr(0, n);
//		vec_Sequence.push_back(sq);
//		//cout << sq << endl;
//		arr[n - 1] = arr[n - 1] + 1;
//		for (int j = n - 1; j >= 0; j--)
//		{
//			if (arr[j] == '2')
//			{
//				arr[j - 1] = arr[j - 1] + 1;
//				arr[j] = '0';
//			}
//		}
//	}
//	//delete[] arr;
//
//	return vec_Sequence;
//}

Vec<GF2X> complement(GF2X x, int m, int k) {
	Vec<GF2X> complement_arr;
	//int n = m - 1 - deg(x);
	int n = m - k;
	vector<string> vec_Sequence = generateSequence(n);

	for (int i = 0; i < vec_Sequence.size(); i++)
	{
		GF2X a = x;
		for (int j = k, l = 0; j < m - 1, l < vec_Sequence[i].length(); j++, l++)
		{
			SetCoeff(a, j, vec_Sequence[i][l]);
		}
		complement_arr.append(a);
	}
	return complement_arr;
}

GF2X GS_Hash(GF2X a, GF2X b, GF2X x, int m, int k, GF2X f) {
	//GF2X f = GF2X();
	//f.SetLength(k);
	//f.normalize();
	//GF2X hash_result = (MulTrunc(a, x, m) + b);

	GF2X result = MulMod(a, x, f) + b;
	GF2X hash_result;

	for (int i = 0; i < k; i++)
	{
		SetCoeff(hash_result, i, result[i]);
	}
	//cout << "result" << result << endl;
	//cout << "hash_result>" << hash_result << endl;
	//cout << "deg(hash_result)" << deg(hash_result) << endl;
	return hash_result;
}
int GS_Protocol_sort_search(int i, vector<long>& correctSet, vector<long> Set, int N, int m, int k, GF2X a, GF2X b, GF2X y, GF2X f) {
	//std::cout << "-------Round<" << i << ">--------" << endl;
	int res = 0;

	Vec<GF2X> complement_arr = complement(y, m, k);

	for (int i = 0; i < complement_arr.length(); i++)
	{
		//cout << complement_arr[i] << endl;
		//cout << "a::" << a << endl;
		GF2X z = MulMod(InvMod(a, f), (complement_arr[i] - b), f);

		long dec_z = GF2X_to_Decimal(z, m);

		bool search_res = binary_search(Set.begin(), Set.end(), dec_z);

		if (search_res)
		{
			//cout << dec_z << endl;
			correctSet.push_back(dec_z);
			res = 1;
		}
		//cout << "--------------------------" << endl;
	}
	return res;
}
int GS_Protocol(int i, Vec<GF2X>& correctSet, Vec<GF2X> Set, int N, int m, int k, GF2X a, GF2X b, GF2X y, GF2X f) {
	std::cout << "-------Round<" << i << ">--------" << endl;
	int res = 0;
	//#pragma omp parallel for
	for (int i = 0; i < N; i++) {

		GF2X x = Set[i];
		GF2X hash_value = GS_Hash(a, b, x, m, k, f);
		if (hash_value == y)
		{
			//std::cout << i << endl;
			correctSet.append(x);
			res = 1;



		}
	}
	return res;
}
int compare(Vec<GF2X> setA, Vec<GF2X> setB) {
	for (int i = 0; i < setA.length(); i++)
	{
		for (int j = 0; j < setB.length(); j++)
		{
			if (setA[i] == setB[j])
			{
				return 1;
			}
		}
	}
	return 0;
}
int compare2(vector<long> setA, vector<long> setB) {
	for (int i = 0; i < setA.size(); i++)
	{
		for (int j = 0; j < setB.size(); j++)
		{
			if (setA[i] == setB[j])
			{
				return 1;
			}
		}
	}
	return 0;
}
int judge(Vec<GF2X> set, GF2X x) {

	if (set.position(x) == -1)
	{
		return 1;
	}
	return 0;
}

int judge2(Vec<GF2X> set, GF2X x) {

	for (int i = 0; i < set.length(); i++)
	{
		//cout <<"set:::" <<set[i] << endl;
		//cout << "x:::" << x << endl;
		//bool res = set[i] == x;
		//cout << "res:::" <<res  << endl;
		if (set[i] == x)
		{
			return 0;
		}
	}
	return 1;
}
void quickSort(vector<long>& data, int left, int right)
{
	if (left >= right)
		return;
	int i = left;
	int j = right;

	long key = data[left];

	while (i < j)
	{
		while (i < j && key <= data[j])
			j--;
		data[i] = data[j];

		while (i < j && key >= data[i])
			i++;
		data[j] = data[i];
	}
	data[i] = key;
	quickSort(data, left, j - 1);
	quickSort(data, i + 1, right);

}
 
template <class Type>
Type stringToNum(const string& str) {
	istringstream iss(str);
	Type num;
	iss >> num;
	return num;
}
int trans(vector<int> arr) {
	int result = 0;
	int bit = 1;
	for (int i = 0; i < 64; i++)
	{
		result = result << 1;
		if (arr[i] == 1) {
			result = result | bit;
		}
	}
	return result;
}

void test(long n1, vector<long> P1_data,  Vec<GF2X> vec_a, Vec<GF2X> vec_b, Vec<GF2X> vec_y, int N, int m, int k, GF2X f) {
	int count = 0;
	int P1_count = 0;
	int P2_count = 0;
	NTL_EXEC_RANGE(n1, first, last)
		for (int i = first; i < last; i++)
		{

			GF2X a = vec_a[i];
			GF2X b = vec_b[i];
			GF2X y = vec_y[i];

			vector<long> P1_correct_set, P2_correct_set;
			P1_count += GS_Protocol_sort_search(i, P1_correct_set, P1_data, N, m, k, a, b, y, f);
			//P2_count += GS_Protocol_sort_search(i, P2_correct_set, P2_data, N, m, k, a, b, y, f);


			// if (compare2(P1_correct_set, P2_correct_set))
			// {
			// 	count += 1;
			// }
		}
	NTL_EXEC_RANGE_END

}

static int parse_positive_arg(int argc, char** argv, int index,
                              const std::string& name, int current) {
	if (index + 1 >= argc) {
		std::cerr << "Missing value for " << name << std::endl;
		std::exit(2);
	}
	char* end = nullptr;
	long parsed = std::strtol(argv[index + 1], &end, 10);
	if (end == argv[index + 1] || *end != '\0' || parsed <= 0) {
		std::cerr << "Invalid value for " << name << ": "
		          << argv[index + 1] << std::endl;
		std::exit(2);
	}
	return static_cast<int>(parsed);
}

int main(int argc, char** argv) {
	//PRNG prng(_mm_set_epi32(4253465, 3434565, 234435, 23987045));
	//block ce = prng.get<block>();

	auto n = thread::hardware_concurrency();
	int n_log = 20;
	int Round = 8000;
	int thread_count = 32;
	bool quiet = false;
	for (int i = 1; i < argc; i++) {
		std::string arg = argv[i];
		if (arg == "--n-log" || arg == "--nlog") {
			n_log = parse_positive_arg(argc, argv, i, arg, n_log);
			i++;
		} else if (arg == "--rounds") {
			Round = parse_positive_arg(argc, argv, i, arg, Round);
			i++;
		} else if (arg == "--threads") {
			thread_count = parse_positive_arg(argc, argv, i, arg, thread_count);
			i++;
		} else if (arg == "--quiet") {
			quiet = true;
		} else if (arg == "--help" || arg == "-h") {
			std::cout << "Usage: gs20.exe [--n-log 20] [--rounds 8000] "
			          << "[--threads 32] [--quiet]\n";
			return 0;
		} else {
			std::cerr << "Unknown argument: " << arg << std::endl;
			return 2;
		}
	}
	if (n_log < 4 || n_log > 22) {
		std::cerr << "--n-log must be between 4 and 22" << std::endl;
		return 2;
	}
	if (thread_count < 1 || thread_count > 256) {
		std::cerr << "--threads must be between 1 and 256" << std::endl;
		return 2;
	}
	SetNumThreads(thread_count);
	double elapsed;
	if (!quiet)
		cout << n << endl;
	int N = 1 << n_log;
	float p = (float)1 / 2;
	if (!quiet)
		cout << "p=" << p << endl;
	float threshold = 0.5;
	int k = log2((int)(threshold * N)) + 1;
	int m = k + 8;
	if (!quiet) {
		cout << "k=" << k << endl;
		cout << "m=" << m << endl;
	}
	cout << "GS_CONFIG n_log=" << n_log << " n=" << N
	     << " rounds=" << Round << " threads=" << thread_count
	     << " k=" << k << " m=" << m << endl;
	string f_filename = "f20.txt";
	string P1_set_filename = "p1_20.txt";
	string P1_sort_filename = "p1_sort_20.txt";
	string P2_set_filename = "p2_20.txt";
	string P2_sort_filename = "p2_sort_20.txt";
	string a_filename = "a20.txt";
	string b_filename = "b20.txt";
	string y_filename = "y20.txt";


	GF2X f = BuildIrred_GF2X(m);

	if (!quiet)
		cout << "deg(f):" << deg(f) << endl;



	Vec<GF2X> P1_Set;
	P1_Set.SetLength(N);
	for (int i = 0; i < N; i++) {

		GF2X x = random_GF2X(m);
		P1_Set.put(i, random_GF2X(m));

	}

	vector<long> P1_data;
	for (int i = 0; i < N; i++) {

		P1_data.push_back(GF2X_to_Decimal(P1_Set[i], m));
	}
	sort(P1_data.begin(), P1_data.end());



	Vec<GF2X> vec_a;
	vec_a.SetLength(Round);

	Vec<GF2X> vec_b;
	vec_b.SetLength(Round);
	Vec<GF2X> vec_y;
	vec_y.SetLength(Round);

	for (int i = 0; i < Round; i++)
	{
		vec_a.put(i, random_GF2X(m));
		vec_b.put(i, random_GF2X(m));
		vec_y.put(i, random_GF2X(k));
	}


	int count = 0;
	int P1_count = 0;
	int P2_count = 0;
	long n1 = Round;
	//long first = 0;
//long last = Round;
	//clock_t start = clock();
#ifdef _WIN32
	auto start = std::chrono::steady_clock::now();
#else
	struct timespec start, finish;
	clock_gettime(CLOCK_MONOTONIC, &start);
#endif
	//#pragma omp parallel for

	test(n1, P1_data, vec_a, vec_b, vec_y, N, m, k, f);


#ifdef _WIN32
	auto finish = std::chrono::steady_clock::now();
	elapsed = std::chrono::duration_cast<std::chrono::duration<double>>(
		finish - start).count();
#else
	clock_gettime(CLOCK_MONOTONIC, &finish);
	elapsed = (finish.tv_sec - start.tv_sec);
	elapsed += (finish.tv_nsec - start.tv_nsec) / 1000000000.0;
#endif
	cout << "Total time===" << elapsed << endl;
	return 0;
}
